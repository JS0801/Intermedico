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
  const beforeLoad = context => {
    if (context.type !== context.UserEventType.PRINT || context.newRecord.type !== 'salesorder' || !context.newRecord.id) return;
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
