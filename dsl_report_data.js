/** @NApiVersion 2.1 
 * @NModuleScope SameAccount 
 * */
define(['N/query','N/runtime','./dsl_report_core'], (query,runtime,core) => {
    'use strict';
    const MAX_ROWS=50000;
    const ACCOUNT_TYPES="'Income','COGS','Expense','OthIncome','OthExpense'";
    function run(sql,params=[]) {
        const paged=query.runSuiteQLPaged({query:sql,params,pageSize:1000});
        if(paged.count>MAX_ROWS)throw new Error('This request exceeds '+MAX_ROWS+' rows. Narrow the filters.');
        let rows=[];
        for(const page of paged.pageRanges) {
            if(runtime.getCurrentScript().getRemainingUsage()<100)throw new Error('The report is too large for an interactive request. Narrow the filters.');
            rows=rows.concat(paged.fetch({index:page.index}).data.asMappedResults());
        }
        return rows;
    }
    function options() {
        return {
            periods:run(`SELECT id,periodname,TO_CHAR(startdate,'YYYY-MM-DD') startdate,TO_CHAR(enddate,'YYYY-MM-DD') enddate,isyear,isquarter,isadjust FROM AccountingPeriod ORDER BY startdate,id`),
            subsidiaries:run(`SELECT id,name,parent,currency,BUILTIN.DF(currency) currencyname FROM Subsidiary ORDER BY id`),
            departments:run(`SELECT id,name FROM Department ORDER BY id`),
            categories:run(`SELECT id,name,budgettype FROM BudgetCategory ORDER BY id`),
            books:run(`SELECT id,name,isprimary FROM AccountingBook WHERE isprimary='T' ORDER BY id`)
        };
    }
    const marks=xs=>xs.map(()=>'?').join(',');
    function requireChoice(items,id,label) {
        const found=items.find(x=>String(x.id)===String(id));
        if(!found)throw new Error('Select a valid '+label+'.');return found;
    }
    function resolve(params,opt) {
        const report=core.REPORTS[params.report];if(!report)throw new Error('Select a configured report.');
        const cutoff=report.id!=='466'?null:requireChoice(opt.periods,params.period,'cutoff period');
        const context=requireChoice(opt.subsidiaries,params.context,'subsidiary context');
        const category=['456','596'].includes(report.id)?null:requireChoice(opt.categories,params.category,'budget category');
        const book=requireChoice(opt.books,params.book,'accounting book');
        const consolidated=params.consolidated==='T';
        let scope=consolidated?core.descendants(opt.subsidiaries,context.id):[String(context.id)];
        if(params.subsidiary) {
            requireChoice(opt.subsidiaries,params.subsidiary,'subsidiary');
            if(!scope.includes(String(params.subsidiary)))throw new Error('Subsidiary filter is outside the selected context.');
            scope=[String(params.subsidiary)];
        }
        const department=params.department==='none'?null:params.department?requireChoice(opt.departments,params.department,'department'):undefined;
        const ranges=report.id==='466'?core.periodRanges(opt.periods,cutoff.id):report.id==='457'?core.comparisonRange(opt.periods,params.fromperiod,params.toperiod):core.expenseRange(opt.periods,params.fromperiod,params.toperiod);
        if(['456','596','465'].includes(report.id)&&!['period','total'].includes(params.columns||'period'))throw new Error('Select a valid column layout.');
        return {report,context,category,book,consolidated,scope:scope.map(Number),department,ranges,params};
    }
    function departmentWhere(f,field,params) {
        if(f.department===null)return ' AND '+field+' IS NULL';
        if(f.department){params.push(Number(f.department.id));return ' AND '+field+' = ?';}
        return '';
    }
    function actuals(f,periods,cutoff) {
        const monthly=['456','596'].includes(f.report.id),withClass=f.report.id==='596';
        // LEDGER preserves debit/credit signs; the explicit CASE provides the P&L display sign.
        // The selected accounting book prevents duplicate GL amounts from multiple books.
        const amount=f.consolidated?
            `BUILTIN.CONSOLIDATE(tal.netamount,'LEDGER','STANDARD','DEFAULT',?,${monthly?'t.postingperiod':'?'},?)`:'tal.netamount';
        const args=f.consolidated?[Number(f.context.id),...(monthly?[]:[Number(cutoff.id)]),Number(f.book.id)]:[];
        args.push(...periods,...f.scope,Number(f.book.id));
        const dept=departmentWhere(f,'tl.department',args);
        const rows=run(`SELECT q.account,q.department,q.departmentname,${withClass?'q.classid,q.classname,':''}${monthly?'q.period,':''}
            SUM(q.amount) amount,SUM(CASE WHEN q.amount IS NULL THEN 1 ELSE 0 END) missingrates
            FROM (SELECT tal.account,${monthly?'t.postingperiod period,':''}tl.department,BUILTIN.DF(tl.department) departmentname,${withClass?'tl.class classid,BUILTIN.DF(tl.class) classname,':''}
                (${amount}) * CASE WHEN a.accttype IN ('Income','OthIncome') THEN -1 ELSE 1 END amount
                FROM TransactionAccountingLine tal
                JOIN Transaction t ON t.id=tal.transaction
                JOIN TransactionLine tl ON tl.transaction=tal.transaction AND tl.id=tal.transactionline
                JOIN Account a ON a.id=tal.account
                WHERE tal.posting='T' AND t.posting='T'
                AND t.postingperiod IN (${marks(periods)})
                AND tl.subsidiary IN (${marks(f.scope)}) AND tal.accountingbook=?
                AND a.accttype IN (${monthly?"'Expense'":ACCOUNT_TYPES}) AND t.type NOT IN ('PeriodEndJournal','PEJ') ${dept}
            ) q GROUP BY q.account,q.department,q.departmentname${withClass?',q.classid,q.classname':''}${monthly?',q.period':''} ORDER BY q.account,q.department${withClass?',q.classid':''}${monthly?',q.period':''}`,args);
        if(rows.some(r=>Number(r.missingrates)>0))throw new Error('Some actuals could not be converted to the selected subsidiary currency. Check consolidated exchange rates.');
        return rows;
    }
    function budgets(f) {
        // Budget values retain their stored sign; report 466's baseline has negative revenue budgets.
        // The Financial-only department display column does not split budget results by department.
        // Budget department filtering still applies before aggregation.
        const monthly=f.report.id==='465';
        const amount=`BUILTIN.CONSOLIDATE(bm.amount,'LEDGER','BUDGET','DEFAULT',?,${monthly?'bm.period':'?'},?)`;
        const args=[Number(f.context.id),...(monthly?[]:[Number(f.ranges.cutoff.id)]),Number(f.book.id)];
        args.push(...f.ranges.current,...f.scope,Number(f.category.id));
        let bookWhere='';
        if(f.book.isprimary==='T')bookWhere=' AND (b.accountingbook IS NULL OR b.accountingbook=?)';
        else bookWhere=' AND b.accountingbook=?';
        args.push(Number(f.book.id));
        const dept=departmentWhere(f,'b.department',args);
        // No fallback to empty budgets: schema, permission, or rate failures must be visible.
        const rows=run(`SELECT q.account,${monthly?'q.period,q.classid,q.classname,':''}SUM(q.amount) amount,
            SUM(CASE WHEN q.amount IS NULL THEN 1 ELSE 0 END) missingrates
            FROM (SELECT b.account,${monthly?'bm.period,b.class classid,BUILTIN.DF(b.class) classname,':''}${amount} amount FROM Budgets b
                JOIN BudgetsMachine bm ON bm.budget=b.id JOIN Account a ON a.id=b.account
                WHERE bm.period IN (${marks(f.ranges.current)}) AND b.subsidiary IN (${marks(f.scope)})
                AND b.category=? ${bookWhere} AND a.accttype IN (${monthly?"'Income','COGS','Expense'":ACCOUNT_TYPES}) ${dept}
            ) q GROUP BY q.account${monthly?',q.period,q.classid,q.classname':''} ORDER BY q.account${monthly?',q.period,q.classid':''}`,args);
        if(rows.some(r=>Number(r.missingrates)>0))throw new Error('Some budgets could not be converted. Check budget exchange rates and the local/global budget category.');
        return rows;
    }
    function load(params,opt) {
        const f=resolve(params,opt);
        const exportFilters=[
            ['Period',f.ranges.currentLabel],
            ...(f.ranges.priorLabel?[['Prior year',f.ranges.priorLabel]]:[]),
            ...(f.category?[['Budget period',f.ranges.currentLabel],['Budget category',f.category.name]]:[]),
            ['Department',f.department===null?'- No Department -':f.department?f.department.name:'All departments'],
            ['Subsidiary context',f.context.name],
            ['Scope',f.consolidated?'Consolidated':'Selected subsidiary only'],
            ...(!['456','596'].includes(f.report.id)?[['Subsidiary filter',params.subsidiary?requireChoice(opt.subsidiaries,params.subsidiary,'subsidiary').name:'All in context']]:[]),
            ['Columns',['456','596','465'].includes(f.report.id)?((params.columns||'period')==='period'?'Accounting Period':'Total'):'Comparative totals'],
            ['Accounting book',f.book.name],['Currency',f.context.currencyname]
        ];
        const accounts=run(`SELECT id,acctnumber,fullname accountname,parent,accttype,
            ${['456','596','465'].includes(f.report.id)?"NULL":'BUILTIN.DF(custrecord_n112_cseg_cmms_so_type)'} category FROM Account
            WHERE accttype IN (${ACCOUNT_TYPES}) ORDER BY id`);
        for (const a of accounts) { a.accountname=String(a.accountname||'').split(' : ').pop(); if(a.acctnumber) a.accountname=a.accountname.replace(new RegExp('^'+String(a.acctnumber).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\s*(?:-\\s*)?'),''); }
        if(f.report.id==='465') {
            const budget=budgets(f),classes=run('SELECT id,name,parent FROM Classification ORDER BY id');
            const result=core.budgetRows(accounts,budget,f.ranges.periods,params.columns||'period',classes);
            return {exportFilters,reportId:f.report.id,name:f.report.name,...result,ranges:f.ranges,generated:new Date().toISOString(),note:budget.length?'':'No budget rows were found for these filters.',
                subtitle:[f.context.name+(f.consolidated?' (Consolidated)':''),f.ranges.currentLabel,'Budget: '+f.category.name,'Department: '+(f.department===null?'- No Department -':f.department?f.department.name:'All'),'Subsidiary: '+(params.subsidiary?requireChoice(opt.subsidiaries,params.subsidiary,'subsidiary').name:'All in context'),'Columns: '+((params.columns||'period')==='period'?'Accounting Period':'Total'),'Book: '+f.book.name,'Currency: '+f.context.currencyname].join(' | ')};
        }
        const current=actuals(f,f.ranges.current,f.ranges.cutoff);
        if(['456','596'].includes(f.report.id)) {
            const result=core.expenseRows(accounts,current,f.ranges.periods,params.columns||'period',f.report.id==='596');
            return {exportFilters,reportId:f.report.id,name:f.report.name,...result,ranges:f.ranges,generated:new Date().toISOString(),note:current.length?'':'No activity was found for these filters.',
                subtitle:[f.context.name+(f.consolidated?' (Consolidated)':''),f.ranges.currentLabel,'Department: '+(f.department===null?'- No Department -':f.department?f.department.name:'All'),'Columns: '+((params.columns||'period')==='period'?'Accounting Period':'Total'),'Book: '+f.book.name,'Currency: '+f.context.currencyname].join(' | ')};
        }
        const prior=actuals(f,f.ranges.prior,f.ranges.priorCutoff);
        const budget=budgets(f);
        const rows=core.buildRows(accounts,current,prior,budget);
        const subtitle=[f.context.name+(f.consolidated?' (Consolidated)':''),
            f.ranges.currentLabel,'Prior: '+f.ranges.priorLabel,
            'Budget: '+f.category.name,'Department: '+(f.department===null?'- No Department -':f.department?f.department.name:'All'),
            'Subsidiary: '+(params.subsidiary?requireChoice(opt.subsidiaries,params.subsidiary,'subsidiary').name:'All in context'),
            'Book: '+f.book.name,'Currency: '+f.context.currencyname].join(' | ');
        return {exportFilters,reportId:f.report.id,name:f.report.name,subtitle,rows,ranges:f.ranges,generated:new Date().toISOString(),
            counts:{current:current.length,prior:prior.length,budget:budget.length},
            note:budget.length?'':'No budget rows were found for these filters.'};
    }
    return {options,resolve,load};
});
