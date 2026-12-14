/**
 * @NApiVersion 2.1
 * @NScriptType UserEventScript
 * Picking-ticket lots remaining until shipment. Picked/Packed quantities remain.
 * Lot/serial lines print only when custcol_release_date_for_picking is set and <= today (matches the template).
 * Unnumbered inventory items show committed quantity regardless of release date.
 */
define(['N/query', 'N/log'], (query, log) => {
  const FIELD_ID = 'custbody_nsps_item_num_and_expiration_';
  const ASSIGNED_SQL = "SELECT tl.id AS lineid, tl.linesequencenumber AS seq, BUILTIN.DF(tl.item) AS item, ABS(NVL(tl.quantitycommitted,0)) AS committed, ia.inventorynumber AS lotid, BUILTIN.DF(ia.inventorynumber) AS lot, inv.expirationdate AS expdate, ia.assigned FROM transactionline tl JOIN (SELECT transaction,transactionline,inventorynumber,SUM(ABS(quantity)) AS assigned FROM inventoryassignment WHERE transaction=? GROUP BY transaction,transactionline,inventorynumber) ia ON ia.transaction=tl.transaction AND ia.transactionline=tl.id LEFT JOIN inventorynumber inv ON inv.id=ia.inventorynumber WHERE tl.custcol_release_date_for_picking IS NOT NULL AND tl.custcol_release_date_for_picking <= SYSDATE ORDER BY tl.linesequencenumber,inv.expirationdate,ia.inventorynumber";
  const SHIPPED_SQL = "SELECT links.previousline AS lineid, ia.inventorynumber AS lotid, SUM(ABS(ia.quantity)) AS shipped FROM (SELECT DISTINCT previousline,nextdoc,nextline FROM NextTransactionLineLink WHERE previousdoc=?) links JOIN transaction f ON f.id=links.nextdoc AND f.type='ItemShip' AND f.status='C' JOIN inventoryassignment ia ON ia.transaction=links.nextdoc AND ia.transactionline=links.nextline GROUP BY links.previousline,ia.inventorynumber";
  const NONLOT_SQL = "SELECT tl.id AS lineid,tl.linesequencenumber AS seq,BUILTIN.DF(tl.item) AS item,NVL(tl.quantitycommitted,0) AS committed FROM transactionline tl JOIN item i ON i.id=tl.item WHERE tl.transaction=? AND NVL(i.islotitem,'F')='F' AND NVL(i.isserialitem,'F')='F' AND NVL(tl.quantitycommitted,0)>0 AND tl.mainline='F' AND tl.taxline='F' ORDER BY tl.linesequencenumber";
  const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const read = (sql, id) => {
    const rows = query.runSuiteQL({query: sql, params: [id]}).asMappedResults();
    if (rows.length >= 5000) throw new Error('Lot query reached the 5000-row limit; refusing an incomplete ticket.');
    return rows;
  };
  const buildTable = id => {
    const assigned = read(ASSIGNED_SQL, id);
    const shipped = {};
    read(SHIPPED_SQL, id).forEach(r => { shipped[r.lineid + ':' + r.lotid] = Number(r.shipped); });
    const used = {};
    const tableRows = [];
    assigned.forEach(r => {
      if (r.lotid == null) return;
      const remaining = Math.max(0, Number(r.assigned) - (shipped[r.lineid + ':' + r.lotid] || 0));
      const qty = Math.round(Math.max(0, Math.min(remaining, Number(r.committed) - (used[r.lineid] || 0))) * 1e8) / 1e8;
      if (!qty) return;
      used[r.lineid] = (used[r.lineid] || 0) + qty;
      tableRows.push({seq: Number(r.seq), html: '<tr><td>' + esc(r.item) + '</td><td>' + esc(r.lot) + '</td><td>' + qty + '</td><td>' + esc(r.expdate) + '</td></tr>'});
    });
    read(NONLOT_SQL, id).forEach(r => {
      const qty = Math.round(Math.max(0, Number(r.committed)) * 1e8) / 1e8;
      if (qty) tableRows.push({seq: Number(r.seq), html: '<tr><td>' + esc(r.item) + '</td><td></td><td>' + qty + '</td><td></td></tr>'});
    });
    const body = tableRows.sort((a, b) => a.seq - b.seq).map(r => r.html).join('');
    if (!body) return '';
    return '<table class="serial"><tr><th>Item/<br />Article</th><th>Number/<br />Numéro</th><th>Quantity/<br />Quantité</th><th>Expiration Date/<br />Date d’expiration</th></tr>' + body + '</table>';
  };
  // Packing slips use the saved fulfillment, including Picked and Packed records.
  // Aggregate bins/statuses by line + inventory number before joining the item.
  // Non-numbered lines use the line quantity once, even with several bins.
  const FULFILLMENT_SQL = `
    SELECT tl.id AS lineid, BUILTIN.DF(tl.item) AS item,
           ABS(tl.quantity) AS lineqty, NVL(u.conversionrate, 1) AS unitrate,
           CASE WHEN i.islotitem = 'T' OR i.isserialitem = 'T' THEN 1 ELSE 0 END AS numbered,
           a.inventorynumber AS lotid, BUILTIN.DF(a.inventorynumber) AS lot,
           inv.expirationdate AS expdate, a.assigned
      FROM transactionline tl
      JOIN item i ON i.id = tl.item
      LEFT JOIN UnitsTypeUom u ON u.internalid = tl.units
      LEFT JOIN (
        SELECT transaction, transactionline, inventorynumber, SUM(ABS(quantity)) AS assigned
          FROM inventoryassignment
         WHERE transaction = ? AND inventorynumber IS NOT NULL
         GROUP BY transaction, transactionline, inventorynumber
      ) a ON a.transaction = tl.transaction AND a.transactionline = tl.id
      LEFT JOIN inventorynumber inv ON inv.id = a.inventorynumber
     WHERE tl.transaction = ? AND tl.mainline = 'F' AND tl.taxline = 'F'
       AND i.itemtype IN ('InvtPart', 'Assembly') AND ABS(tl.quantity) > 0
     ORDER BY tl.linesequencenumber, tl.id, inv.expirationdate, a.inventorynumber`;

  const buildFulfillmentTable = id => {
    const rows = query.runSuiteQL({query: FULFILLMENT_SQL, params: [id, id]}).asMappedResults();
    if (rows.length >= 5000) throw new Error('Packing slip query reached the 5000-row limit.');
    const totals = new Map();
    const body = rows.map(r => {
      const numbered = Number(r.numbered) === 1;
      const rate = Number(r.unitrate);
      const baseQty = Number(numbered ? r.assigned : r.lineqty);
      if (!(rate > 0) || !(baseQty > 0) || (numbered && (!r.lotid || !r.lot))) {
        throw new Error('Incomplete fulfillment detail on line ' + r.lineid);
      }
      const sum = totals.get(r.lineid) || {expected: Number(r.lineqty), assigned: 0};
      sum.assigned += baseQty;
      totals.set(r.lineid, sum);
      const qty = Math.round(baseQty / rate * 1e8) / 1e8;
      return '<tr><td>' + esc(r.item) + '</td><td>' + (numbered ? esc(r.lot) : '') +
        '</td><td>' + qty + '</td><td>' + (numbered ? esc(r.expdate) : '') + '</td></tr>';
    }).join('');
    totals.forEach((sum, line) => {
      if (Math.abs(sum.expected - sum.assigned) > 1e-8) {
        throw new Error('Lot quantities do not match fulfillment line ' + line);
      }
    });
    if (!body) return {html: '', count: 0};
    const html = '<table class="serial"><tr><th>Item/<br />Article</th><th>Number/<br />Numéro</th><th>Quantity/<br />Quantité</th><th>Expiration Date/<br />Date d’expiration</th></tr>' + body + '</table>';
    return {html, count: rows.length};
  };

  const beforeLoad = context => {
    if (context.type !== context.UserEventType.PRINT || !context.newRecord.id) return;
    const rec = context.newRecord;
    if (rec.type === 'itemfulfillment') {
      try {
        const {html, count} = buildFulfillmentTable(rec.id);
        rec.setValue({fieldId: FIELD_ID, value: html});
        log.audit({title: 'Packing slip inventory', details: {fulfillmentId: rec.id, rows: count}});
      } catch (e) {
        log.error({title: 'Packing slip inventory failed: ' + rec.id, details: e});
        throw e;
      }
      return;
    }
    if (rec.type !== 'salesorder') return;
    try {
      const html = buildTable(context.newRecord.id);
      context.newRecord.setValue({fieldId: FIELD_ID, value: html});
      log.audit({title: 'Picking ticket remaining lots', details: {salesOrderId: context.newRecord.id, html: html}});
    } catch (e) {
      log.error({title: 'Picking ticket remaining lots failed', details: e});
      throw e;
    }
  };
  return {beforeLoad};
});
