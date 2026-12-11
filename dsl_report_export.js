/** @NApiVersion 2.1 
 * @NModuleScope SameAccount 
 * */
define(['N/file','N/compress','N/render','./dsl_report_core'],(file,compress,render,core)=>{
    'use strict';
    const e=core.esc;
    // Use the resolved report model: edits to the screen after Load do not rename
    // an export with filters that were never applied to its figures.
    function filterEntries(model) {
        if(model.exportFilters)return model.exportFilters;
        return String(model.subtitle||'').split(' | ').filter(Boolean).map((part,i)=>{
            const colon=part.indexOf(': ');
            return colon>=0?[part.slice(0,colon),part.slice(colon+2)]:[i===0?'Subsidiary context':'Period',part];
        });
    }
    function filterLines(model,rows) {
        const entries=filterEntries(model).map(([label,value])=>label+': '+value);
        entries.push('Export rows: '+(model.rows&&rows.length<model.rows.length?'Current expansion':'All rows'));
        const lines=['Applied filters'];
        for(let i=0;i<entries.length;i+=2)lines.push(entries.slice(i,i+2).join('   |   '));
        return lines;
    }
    function fileStem(model,rows=model.rows) {
        const reportNames={'456':'PnL-Dept','596':'PnL-Dept-Cat','465':'DSL-Budget','457':'DSL-Period','466':'DSL-YTD'};
        const slug=value=>String(value||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/&/g,'and').replace(/[^a-zA-Z0-9-]+/g,'-').replace(/-+/g,'-').replace(/^-|-$/g,'');
        const f=Object.fromEntries(filterEntries(model));
        const context=value=>({'BIO-DSL Holdings Inc.':'BIO','Inter Medico':'IM','BIO-DSL Holdings Elimination':'BIO-Elim'}[value]||slug(value));
        const period=String(f.Period||model.ranges.currentLabel||'').replace(/([A-Za-z]+) (\d{4}) – ([A-Za-z]+) \2/g,'$1-$3-$2');
        const department={'All departments':'All','All':'All','- No Department -':'NoDept'}[f.Department]||f.Department;
        const parts=[reportNames[model.reportId]||slug(model.name),slug(period),slug(department)];
        if(f['Subsidiary context'])parts.push(context(f['Subsidiary context'])+(f.Scope==='Consolidated'?'-Con':''));
        if(f['Budget category'])parts.push(slug(f['Budget category']));
        if(f['Subsidiary filter']&&f['Subsidiary filter']!=='All in context')parts.push('Sub-'+context(f['Subsidiary filter']));
        if(f.Columns==='Total')parts.push('Total');
        // Standard defaults stay in the full filter block inside the export.
        if(f['Accounting book']&&f['Accounting book']!=='Primary Accounting Book')parts.push('Book-'+slug(f['Accounting book']));
        if(f.Currency&&f.Currency!=='CAD')parts.push(slug(f.Currency));
        if(model.rows&&rows.length<model.rows.length)parts.push('Visible-rows');
        const name=parts.join('_');
        if(name.length<=235)return name;
        // Bound long custom names without silently creating identical filenames.
        let hash=2166136261;for(let i=0;i<name.length;i++)hash=Math.imul(hash^name.charCodeAt(i),16777619)>>>0;
        return name.slice(0,226)+'_'+hash.toString(16).padStart(8,'0');
    }
    function isPercent(model,i){return !model.columns&&(i===5||i===10);}
    function format(model,n,i){if(model.decimals===2&&!isPercent(model,i))return core.outputNumber(n).toLocaleString('en-CA',{minimumFractionDigits:2,maximumFractionDigits:2}).replace(/^-0\.00$/,'0.00');return core.fmt(n,isPercent(model,i));}
    function colName(i){let name='';for(i++;i;i=Math.floor((i-1)/26))name=String.fromCharCode(65+(i-1)%26)+name;return name;}
    function headers(model) {if(model.columns)return model.columns;const suffix=model.reportId==='457'?'':' YTD';return ['Financial Row','Department: Name','This Period'+suffix+'\n'+model.ranges.currentLabel,'Prior Period'+suffix+'\n'+model.ranges.priorLabel,'Variance','% Variance','Service Order Type','This Period'+suffix+'\n'+model.ranges.currentLabel,'Budget\n'+model.ranges.currentLabel,'Variance','% Variance'];}
    function cells(r) {if(r.cells)return r.cells;if(!r.v||r.kind==='group')return [r.label,r.department,'','','','',r.category||'','','','',''];const v=core.values(r.v);return [r.label,r.department,v[0],v[1],v[2],v[3],r.category||'',v[4],v[5],v[6],v[7]];}
    function pdfWidths(model) {
        const count=headers(model).length;
        return model.reportId==='465'?[28,...Array(count-1).fill(72/(count-1))]:model.reportId==='596'?[24,10,10,...Array(count-3).fill(56/(count-3))]:model.columns?[28,12,...Array(count-2).fill(60/(count-2))]:[20,10,8,8,6,6,4,8,8,6,6];
    }
    // Bound each table to a page; BFO's automatic splitting of a large table can clip
    // continuation headers. Explicit page breaks reset the table and title together.
    function pdfPages(model,rows) {
        const widths=pdfWidths(model),pages=[];let page=[],height=0;
        const rowHeight=r=>Math.max(...cells(r).map((v,i)=>{
            const value=typeof v==='number'?format(model,v,i):String(v||'');
            const available=1154*widths[i]/100-8-(i===0?Math.min(r.depth*7,42):0);
            // Conservative Helvetica 7pt width, with room for wrapping and cell padding.
            const chars=Math.max(1,Math.floor(available/4.2));
            return value.split(/\n/).reduce((n,line)=>n+Math.max(1,Math.ceil(line.length/chars)),0)*10+8;
        }));
        const titleSpace=40+filterLines(model,rows).reduce((n,line)=>n+Math.max(1,Math.ceil(line.length/150))*12,0)+(model.note?30:0);
        const budget=Math.max(180,690-titleSpace);
        for(let i=0;i<rows.length;i++){
            const r=rows[i],h=rowHeight(r),next=r.kind==='group'&&i+1<rows.length?rowHeight(rows[i+1]):0;
            if(page.length&&(height+h+next>budget||page.length>=32)){pages.push(page);page=[];height=0;}
            page.push(r);height+=h;
        }
        if(page.length||!pages.length)pages.push(page);return pages;
    }
    function pdfXml(model,rows) {
        const widths=pdfWidths(model);
        const head=headers(model).map((h,i)=>`<th width="${widths[i]}%">${e(h).replace(/\n/g,'<br/>')}</th>`).join('');
        const rowXml=r=>'<tr class="'+r.kind+'">'+cells(r).map((v,i)=>{
            const numeric=typeof v==='number',value=numeric?format(model,v,i):v;
            return `<td width="${widths[i]}%"${numeric?' align="right"':''}${i===0?' style="padding-left:'+Math.min(r.depth*7,42)+'pt"':''}>${numeric&&String(value).startsWith('-')?'<span color="#b32727">':''}${e(value)||'&#160;'}${numeric&&String(value).startsWith('-')?'</span>':''}</td>`;
        }).join('')+'</tr>';
        const pages=pdfPages(model,rows).map(page=>`<p class="report-title">${e(model.name)}</p><p class="report-filters">${filterLines(model,rows).map(line=>e(line)).join('<br/>')}</p>${model.note?`<p>${e(model.note)}</p>`:''}<table page-break-inside="avoid"><thead><tr>${head}</tr></thead><tbody>${page.map(rowXml).join('')}</tbody></table>`).join('<pbr/>');
        return `<?xml version="1.0"?><!DOCTYPE pdf PUBLIC "-//big.faceless.org//report" "report-1.1.dtd"><pdf><head>
        <macrolist><macro id="footer"><p align="right" style="font-size:7pt">${e(model.generated)} | Page <pagenumber/> of <totalpages/></p></macro></macrolist>
        <style>body{font-family:Helvetica;font-size:7pt}.report-title{font-size:12pt;font-weight:bold;margin:0 0 8pt}.report-filters{font-size:8pt;line-height:12pt;margin:0 0 12pt}table{width:100%;table-layout:fixed;border-collapse:collapse}th{background-color:#e7eaf0;font-weight:bold;text-align:left;padding:5pt 3pt}td{padding:3pt;border-bottom:0.3pt solid #ddd}.group td{font-weight:bold;background-color:#f3f4f7}.total td{font-weight:bold;border-top:0.5pt solid #aaa}.summary td{font-weight:bold;background-color:#eef1f5}.grandtotal td{font-weight:bold;background-color:#dce5ef;border-top:1pt solid #38495d}</style>
        </head><body size="A3-landscape" padding="24pt 18pt 24pt 18pt" footer="footer" footer-height="18pt">${pages}</body></pdf>`;
    }
    const xmlHead='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    function xlsxParts(model,rows) {
        const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
        const lastCol=colName(headers(model).length-1);
        function text(v,col,row,style=0){return `<c r="${col}${row}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${e(v)}</t></is></c>`;}
        const filterText=filterLines(model,rows).join('\n');
        const filterHeight=filterLines(model,rows).reduce((n,line)=>n+Math.max(1,Math.ceil(line.length/(headers(model).length<=3?80:150)))*15,0)+8;
        let sheetRows=[`<row r="1" ht="24" customHeight="1">${text(model.name,'A',1,1)}</row>`,`<row r="2" ht="${filterHeight}" customHeight="1">${text(filterText,'A',2,5)}</row>`,`<row r="3">${text(model.generated+(model.note?' | '+model.note:''),'A',3,5)}</row>`,`<row r="4" ht="42" customHeight="1">${headers(model).map((h,i)=>text(h,colName(i),4,1)).join('')}</row>`];
        rows.forEach((r,idx)=>{const rn=idx+5;sheetRows.push(`<row r="${rn}" outlineLevel="${Math.min(r.depth,7)}">`+cells(r).map((v,i)=>{const col=colName(i),bold=['total','summary','grandtotal','group'].includes(r.kind);if(typeof v==='number'){const pct=isPercent(model,i);return `<c r="${col}${rn}" s="${pct?(bold?7:3):(bold?6:2)}"><v>${core.outputNumber(pct?v/100:v)}</v></c>`;}return text(i===0?'  '.repeat(r.depth)+v:v,col,rn,bold?4:0);}).join('')+'</row>');});
        const sheet=xmlHead+`<worksheet xmlns="${ns}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0"><pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols><col min="1" max="1" width="55" customWidth="1"/><col min="2" max="2" width="27" customWidth="1"/>${headers(model).length>2?`<col min="3" max="${headers(model).length}" width="20" customWidth="1"/>`:``}</cols><sheetData>${sheetRows.join('')}</sheetData><mergeCells count="3"><mergeCell ref="A1:${lastCol}1"/><mergeCell ref="A2:${lastCol}2"/><mergeCell ref="A3:${lastCol}3"/></mergeCells><printOptions horizontalCentered="1"/><pageMargins left="0.25" right="0.25" top="0.4" bottom="0.4" header="0.2" footer="0.2"/><pageSetup paperSize="8" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`;
        let styles=xmlHead+`<styleSheet xmlns="${ns}"><numFmts count="2"><numFmt numFmtId="164" formatCode="[&gt;=0.5]#,##0;[Red][&lt;=-0.5]-#,##0;&quot;0&quot;"/><numFmt numFmtId="165" formatCode="[&gt;=0.00005]0.00%;[Red][&lt;=-0.00005]-0.00%;&quot;0.00%&quot;"/></numFmts><fonts count="2"><font><sz val="10"/><name val="Calibri"/></font><font><b/><sz val="10"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE7EAF0"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="8"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="center"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1"/></xf><xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
        if(model.decimals===2)styles=styles.replace('[&gt;=0.5]#,##0;[Red][&lt;=-0.5]-#,##0;&quot;0&quot;','[&gt;=0.005]#,##0.00;[Red][&lt;=-0.005]-#,##0.00;&quot;0.00&quot;');
        return {
            '[Content_Types].xml':xmlHead+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
            '_rels/.rels':xmlHead+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
            'xl/workbook.xml':xmlHead+`<workbook xmlns="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="P&amp;L" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'P&amp;L'!$1:$4</definedName></definedNames></workbook>`,
            'xl/_rels/workbook.xml.rels':xmlHead+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
            'xl/styles.xml':styles,'xl/worksheets/sheet1.xml':sheet
        };
    }
    function download(response,model,kind,rows=model.rows) {
        const stem=fileStem(model,rows);
        if(kind==='pdf') {const out=render.xmlToPdf({xmlString:pdfXml(model,rows)});out.name=stem+'.pdf';response.writeFile({file:out,isInline:false});return;}
        const parts=xlsxParts(model,rows),archive=compress.createArchiver();
        for(const path of Object.keys(parts)) {const i=path.lastIndexOf('/');archive.add({file:file.create({name:path.slice(i+1),fileType:file.Type.XMLDOC,contents:parts[path]}),...(i<0?{}:{directory:path.slice(0,i)})});}
        const zipped=archive.archive({name:stem+'.zip'});
        const out=file.create({name:stem+'.xlsx',fileType:file.Type.EXCEL,contents:zipped.getContents()});
        response.writeFile({file:out,isInline:false});
    }
    return {fileStem,filterEntries,filterLines,pdfPages,format,isPercent,headers,cells,pdfXml,xlsxParts,download};
});
