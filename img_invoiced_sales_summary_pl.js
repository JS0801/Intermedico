/**
 * @NApiVersion 2.1
 * @NScriptType Portlet
 * @NModuleScope SameAccount
 *
 * Invoiced Sales Summary - CEO dashboard portlet
 * ------------------------------------------------------------------
 * Daily / MTD / QTD / YTD invoiced sales vs last year, as of the last
 * business day (Mon/Sun/Sat -> previous Friday, otherwise yesterday).
 *
 * Data sources, by day:
 *   - before CUTOVER : historic CSV in the File Cabinet (pre-NetSuite totals)
 *   - CUTOVER onward : live NetSuite invoices + credit memos, using the same
 *                      criteria as saved searches 3244 / 3308
 * Once LY no longer reaches back before CUTOVER (Jan 2028), the CSV is simply
 * never read for a day in range, so no change is needed then.
 *
 * Script parameters (all optional):
 *   custscript_iss_hist_file  - File Cabinet id of the historic CSV (default 51379)
 *   custscript_iss_asof       - Date; overrides the as-of date (testing only)
 */
define(['N/search', 'N/file', 'N/runtime', 'N/log'], (search, file, runtime, log) => {

    const DEFAULT_HIST_FILE = 51379;
    const CUTOVER = '2026-09-01';   // first day taken from NetSuite (first NS sales day is 2026-09-02)

    // Same criteria as "Invoiced Sales Data - DS" (3244)
    const BASE_FILTERS = [
        ['type', 'anyof', 'CustCred', 'CustInvc'], 'AND',
        ['mainline', 'is', 'F'], 'AND',
        ['taxline', 'is', 'F'], 'AND',
        ['shipping', 'is', 'F'], 'AND',
        ['posting', 'is', 'T'], 'AND',
        ['item.type', 'noneof', 'OthCharge', 'Service', 'NonInvtPart'], 'AND',
        ['item', 'noneof', '10461', '10462'],          // Rev Rec Cut-Over / Rev Rec Reverse
        'AND', [['trandate', 'within', 'thisyear'], 'OR', ['trandate', 'within', 'lastyear']]
    ];

    // Last business day, in the user's timezone ({today})
    const ASOF_SQL = "(TRUNC({today}) - CASE TO_CHAR({today},'DY','NLS_DATE_LANGUAGE=ENGLISH') " +
                     "WHEN 'MON' THEN 3 WHEN 'SUN' THEN 2 ELSE 1 END)";

    /* ---------------- data ---------------- */

    /** NetSuite daily totals { 'YYYY-MM-DD': amount } and the as-of date */
    const getNetSuiteDays = () => {
        const s = search.create({
            type: search.Type.TRANSACTION,
            filters: BASE_FILTERS,
            columns: [
                search.createColumn({ name: 'formulatext', summary: search.Summary.GROUP, formula: "TO_CHAR({trandate},'YYYY-MM-DD')" }),
                search.createColumn({ name: 'formulatext', summary: search.Summary.GROUP, formula: "TO_CHAR(" + ASOF_SQL + ",'YYYY-MM-DD')" }),
                search.createColumn({ name: 'amount', summary: search.Summary.SUM })
            ]
        });
        const days = {};
        let asOf = null;
        const paged = s.runPaged({ pageSize: 1000 });
        paged.pageRanges.forEach(range => {
            paged.fetch({ index: range.index }).data.forEach(r => {
                const c = s.columns;
                days[r.getValue(c[0])] = parseFloat(r.getValue(c[2])) || 0;
                asOf = asOf || r.getValue(c[1]);
            });
        });
        return { days, asOf };
    };

    /** Historic CSV -> { 'YYYY-MM-DD': amount }. Accepts MM/DD/YYYY or YYYY-MM-DD and "1,234.56" amounts. */
    const getHistoricDays = (fileId) => {
        const days = {};
        const lines = file.load({ id: fileId }).getContents().split(/\r?\n/);
        lines.forEach((line, i) => {
            if (!line.trim()) return;
            const m = line.match(/^\s*"?([^,"]+)"?\s*,\s*"?([^"]*)"?\s*$/);
            if (!m) return;
            const amt = parseFloat(m[2].replace(/[$,\s]/g, ''));
            if (isNaN(amt)) { if (i > 0) log.audit('Historic CSV: skipped line ' + (i + 1), line); return; }
            let d = m[1].trim(), key;
            let p;
            if ((p = d.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) key = p[3] + '-' + pad(p[1]) + '-' + pad(p[2]);
            else if ((p = d.match(/^(\d{4})-(\d{2})-(\d{2})$/))) key = d;
            else { log.audit('Historic CSV: bad date on line ' + (i + 1), line); return; }
            days[key] = (days[key] || 0) + amt;
        });
        return days;
    };

    /* ---------------- calculation ---------------- */

    const pad = n => ('0' + n).slice(-2);
    const ymd = d => d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
    const parseYmd = s => { const p = s.split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2])); };

    /** Same calendar date one year earlier (Feb 29 -> Feb 28) */
    const lastYear = d => {
        const y = d.getUTCFullYear() - 1, m = d.getUTCMonth();
        const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
        return new Date(Date.UTC(y, m, Math.min(d.getUTCDate(), lastDay)));
    };
    const monthStart = d => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
    const quarterStart = d => new Date(Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 3) * 3, 1));
    const yearStart = d => new Date(Date.UTC(d.getUTCFullYear(), 0, 1));

    /** Combine sources, then total each period (string compare works on YYYY-MM-DD) */
    const calculate = (nsDays, histDays, asOfStr) => {
        const amountFor = key => (key < CUTOVER ? histDays[key] : nsDays[key]) || 0;
        const allKeys = Object.keys(Object.assign({}, histDays, nsDays));
        const total = (from, to) => {
            const a = ymd(from), b = ymd(to);
            return allKeys.reduce((s, k) => (k >= a && k <= b ? s + amountFor(k) : s), 0);
        };
        const asOf = parseYmd(asOfStr), ly = lastYear(asOf);
        const r = {
            asOf, ly,
            daily: total(asOf, asOf),
            mtd: total(monthStart(asOf), asOf),   lyMtd: total(monthStart(ly), ly),
            qtd: total(quarterStart(asOf), asOf), lyQtd: total(quarterStart(ly), ly),
            ytd: total(yearStart(asOf), asOf),    lyYtd: total(yearStart(ly), ly)
        };
        const pct = (a, b) => (b ? (a - b) / Math.abs(b) : null);
        r.mtdVar = pct(r.mtd, r.lyMtd);
        r.qtdVar = pct(r.qtd, r.lyQtd);
        r.ytdVarAmt = r.ytd - r.lyYtd;
        r.ytdVar = pct(r.ytd, r.lyYtd);
        return r;
    };

    /* ---------------- rendering ---------------- */

    const money = n => (n < 0 ? '-' : '') + '$' + Math.round(Math.abs(n)).toLocaleString('en-US');
    const pctTxt = n => (n === null ? 'n/a' : (n * 100).toFixed(1) + '%');
    const tone = n => (n === null ? '#555' : n >= 0 ? '#1e7b34' : '#b3261e');
    const mdY = d => (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + '/' + d.getUTCFullYear();

    const render = (r) => {
        const range = (a, b) => mdY(a) + ' – ' + mdY(b);
        const cols = [
            ['Daily',      money(r.daily),       range(r.asOf, r.asOf)],
            ['MTD',        money(r.mtd),         range(monthStart(r.asOf), r.asOf)],
            ['LY MTD',     money(r.lyMtd),       range(monthStart(r.ly), r.ly)],
            ['MTD Var %',  pctTxt(r.mtdVar),     '', tone(r.mtdVar)],
            ['QTD',        money(r.qtd),         range(quarterStart(r.asOf), r.asOf)],
            ['LY QTD',     money(r.lyQtd),       range(quarterStart(r.ly), r.ly)],
            ['QTD Var %',  pctTxt(r.qtdVar),     '', tone(r.qtdVar)],
            ['YTD',        money(r.ytd),         range(yearStart(r.asOf), r.asOf)],
            ['LY YTD',     money(r.lyYtd),       range(yearStart(r.ly), r.ly)],
            ['YTD Var $',  money(r.ytdVarAmt),   '', tone(r.ytdVarAmt)],
            ['YTD Var %',  pctTxt(r.ytdVar),     '', tone(r.ytdVar)]
        ];
        const th = 'padding:6px 8px;text-align:right;background:#f2f4f7;border-bottom:1px solid #d0d5dd;font-weight:600;white-space:nowrap;';
        const td = 'padding:6px 8px;text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;';
        return '<div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#222;">' +
            '<div style="margin:2px 0 8px 0;color:#555;">As of <b>' + mdY(r.asOf) + '</b> (last business day)</div>' +
            '<div style="overflow-x:auto;"><table style="border-collapse:collapse;width:100%;">' +
            '<tr><th style="' + th + 'text-align:left;">Sales</th>' + cols.map(c => '<th style="' + th + '">' + c[0] + '</th>').join('') + '</tr>' +
            '<tr><td style="' + td + 'text-align:left;font-weight:600;">Total</td>' +
                cols.map(c => '<td style="' + td + (c[3] ? 'color:' + c[3] + ';font-weight:600;' : '') + '">' + c[1] + '</td>').join('') + '</tr>' +
            '<tr><td style="' + td + 'text-align:left;color:#888;font-size:10px;"></td>' +
                cols.map(c => '<td style="' + td + 'color:#888;font-size:10px;">' + c[2] + '</td>').join('') + '</tr>' +
            '</table></div></div>';
    };

    /* ---------------- entry point ---------------- */

    const render_ = (params) => {
        const portlet = params.portlet;
        portlet.title = 'Invoiced Sales Summary';
        try {
            const script = runtime.getCurrentScript();
            const fileId = script.getParameter({ name: 'custscript_iss_hist_file' }) || DEFAULT_HIST_FILE;
            const asOfOverride = script.getParameter({ name: 'custscript_iss_asof' });

            const ns = getNetSuiteDays();
            const hist = getHistoricDays(fileId);
            const asOfStr = asOfOverride ? ymd(new Date(Date.UTC(asOfOverride.getFullYear(), asOfOverride.getMonth(), asOfOverride.getDate()))) : ns.asOf;

            portlet.html = render(calculate(ns.days, hist, asOfStr));
        } catch (e) {
            log.error('Invoiced Sales Summary portlet', e);
            portlet.html = '<div style="color:#b3261e;font-family:Arial;font-size:12px;">Could not load Invoiced Sales Summary: ' +
                String(e.message || e).replace(/</g, '&lt;') + '</div>';
        }
    };

    return { render: render_ };
});
