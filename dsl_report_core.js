/** @NApiVersion 2.1 
 * @NModuleScope SameAccount 
 * */
define([], () => {
    'use strict';
    const REPORTS = Object.freeze({
        '456': {id:'456',name:'Profit and Loss by Department',filters:['fromperiod','toperiod','context','consolidated','department','columns','book'],filterHint:'Choose the reporting period range and department. This report uses the saved operating-expense layout.',defaultContext:'Inter Medico',defaultScope:'F',defaultDepartment:'MARKETING'},
        '596': {id:'596',name:'Profit and Loss by Department (with Category)',filters:['fromperiod','toperiod','context','consolidated','department','columns','book'],filterHint:'Choose the period range and department. Category comes from the transaction line.',defaultContext:'Inter Medico',defaultScope:'F',defaultDepartment:'OPERATIONS'},
        '465': {id:'465',name:'DSL Budget P&L by Department',filters:['fromperiod','toperiod','context','consolidated','category','department','subsidiary','columns','book'],filterHint:'Choose the budget period range. Accounting Period shows each month and the range total.',defaultDepartment:'SERVICE'},
        '457': {id:'457',name:'DSL Period Comparative Dept P&L',filters:['fromperiod','toperiod','context','consolidated','category','department','subsidiary','book'],filterHint:'Compare the selected period range with the equivalent periods in the prior fiscal year. Budget uses the selected range.'},
        '466': { id: '466', name: 'DSL YTD Comparative Dept P&L', budgetDepartment: 'blank', filters: ['period','context','consolidated','category','department','subsidiary','book'], filterHint: 'Select the last period to include. YTD runs from the fiscal-year start through that period.' }
    });
    const TYPES = { Income: 'income', COGS: 'cogs', Expense: 'expense', OthIncome: 'otherincome', OthExpense: 'otherexpense' };
    const esc = value => String(value == null ? '' : value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    function number(value) {
        const n = Number(value == null || value === '' ? 0 : value);
        if (!Number.isFinite(n)) throw new Error('Invalid financial amount returned by the data source.');
        return n;
    }
    const zero = () => ({actual:0, prior:0, budget:0});
    function add(target, value, sign=1) { for (const k of ['actual','prior','budget']) target[k] += number(value[k]) * sign; return target; }
    function values(v) {
        const actual=number(v.actual), prior=number(v.prior), budget=number(v.budget);
        return [actual,prior,actual-prior,prior===0?0:(actual-prior)/prior*100,actual,budget,actual-budget,budget===0?0:(actual-budget)/budget*100];
    }
    // Normalize only at output boundaries to Excel's 15 significant-digit precision.
    // Aggregation retains source precision; this removes binary tails such as 89174.49999999996.
    const outputNumber = n => Number(number(n).toPrecision(15));
    function fmt(n, pct=false) {
        const formatted=outputNumber(n).toLocaleString('en-CA',{minimumFractionDigits:pct?2:0,maximumFractionDigits:pct?2:0});
        // Remove only a displayed negative zero; preserve the original amount for calculations.
        return formatted.replace(/^-0(?:\.0+)?$/,pct?'0.00':'0')+(pct?'%':'');
    }
    const isDisplayNegative = (n,pct=false) => fmt(n,pct).startsWith('-');
    function descendants(items, root) {
        const ids=new Set([String(root)]); let changed=true;
        while(changed) { changed=false; for(const x of items) if(ids.has(String(x.parent))&&!ids.has(String(x.id))) {ids.add(String(x.id));changed=true;} }
        return [...ids];
    }
    function periodRanges(periods, cutoffId) {
        const cutoff=periods.find(p=>String(p.id)===String(cutoffId));
        if(!cutoff||cutoff.isyear==='T'||cutoff.isquarter==='T'||cutoff.isadjust==='T') throw new Error('Select a regular posting period as the YTD cutoff.');
        const years=periods.filter(p=>p.isyear==='T'&&p.startdate<=cutoff.startdate&&p.enddate>=cutoff.enddate);
        if(years.length!==1) throw new Error('The cutoff does not resolve to one fiscal year. Configure the fiscal calendar before running this report.');
        const fy=years[0];
        const priorYears=periods.filter(p=>p.isyear==='T'&&p.enddate<fy.startdate).sort((a,b)=>b.enddate.localeCompare(a.enddate));
        if(!priorYears.length) throw new Error('Prior fiscal year is missing.');
        const py=priorYears[0];
        if(priorYears.filter(p=>p.enddate===py.enddate).length!==1) throw new Error('Multiple fiscal calendars require an explicit prior-year mapping.');
        const regular=y=>periods.filter(p=>p.isyear!=='T'&&p.isquarter!=='T'&&p.isadjust!=='T'&&p.startdate>=y.startdate&&p.enddate<=y.enddate).sort((a,b)=>a.startdate.localeCompare(b.startdate)||Number(a.id)-Number(b.id));
        const months=regular(fy), priorMonths=regular(py), idx=months.findIndex(p=>String(p.id)===String(cutoff.id));
        if(idx<0||priorMonths.length<=idx) throw new Error('No equivalent prior-year cutoff period.');
        const priorCutoff=priorMonths[idx];
        const included=(year,end)=>periods.filter(p=>p.isyear!=='T'&&p.isquarter!=='T'&&p.startdate>=year.startdate&&p.enddate<=end.enddate).map(p=>Number(p.id));
        return {cutoff,priorCutoff,current:included(fy,cutoff),prior:included(py,priorCutoff),currentLabel:months[0].periodname+' – '+cutoff.periodname,priorLabel:priorMonths[0].periodname+' – '+priorCutoff.periodname};
    }
    function buildRows(accounts, actuals, priors, budgets) {
        const map=new Map(accounts.map(a=>[String(a.id),{...a,id:String(a.id),children:[],lines:new Map(),v:zero()}]));
        function accumulate(source,key) {
            for(const r of source) {
                const a=map.get(String(r.account)); if(!a||!TYPES[a.accttype]) throw new Error('Financial account is missing from the account hierarchy: '+r.account);
                const d=key==='budget'?'__budget__':String(r.department==null?'__none__':r.department);
                if(!a.lines.has(d)) a.lines.set(d,{department:key==='budget'?'':(r.departmentname||'- No Department -'),v:zero()});
                a.lines.get(d).v[key]+=number(r.amount);
            }
        }
        accumulate(actuals,'actual');accumulate(priors,'prior');accumulate(budgets,'budget');
        // Remove only lines that are zero in every comparison measure, before shaping the hierarchy.
        for(const a of map.values())for(const [key,line] of a.lines)if(Object.values(line.v).every(n=>n===0))a.lines.delete(key);
        const groups={income:[],cogs:[],expense:[],otherincome:[],otherexpense:[]};
        for(const a of map.values()) {
            if(!TYPES[a.accttype]) continue;
            const parent=map.get(String(a.parent));
            if(parent&&TYPES[parent.accttype]===TYPES[a.accttype]) parent.children.push(a); else groups[TYPES[a.accttype]].push(a);
        }
        const visiting=new Set(),visited=new Set();
        function total(a) {
            if(visiting.has(a.id)) throw new Error('Cycle in account hierarchy.');
            if(visited.has(a.id))return;
            visiting.add(a.id);a.children.sort(sortAccount);
            for(const l of a.lines.values()) add(a.v,l.v);
            for(const c of a.children){total(c);add(a.v,c.v);}
            a.active=a.lines.size>0||a.children.some(c=>c.active);visiting.delete(a.id);visited.add(a.id);
        }
        function sortAccount(a,b){return String(a.acctnumber||'').localeCompare(String(b.acctnumber||''),undefined,{numeric:true})||a.id.localeCompare(b.id);}
        for(const a of map.values()) if(TYPES[a.accttype])total(a);
        const rows=[];let seq=0;
        function row(label,department,depth,parent,v,kind,category='') {const r={id:kind==='group'?'g:'+encodeURIComponent((parent||'root')+'|'+label):'r'+(++seq),label,department,depth,parent,v:v?{...v}:null,kind,category};rows.push(r);return r.id;}
        function account(a,depth,parent) {
            if(!a.active)return;
            const label=(a.acctnumber?a.acctnumber+' - ':'')+a.accountname;
            const lines=[...a.lines.values()].sort((a,b)=>a.department.localeCompare(b.department));
            const children=a.children.filter(c=>c.active);
            if(!children.length&&lines.length===1){row(label,lines[0].department,depth,parent,lines[0].v,'detail',a.category||'');return;}
            const id=row(label,'',depth,parent,a.v,'group',a.category||'');
            for(const l of lines)row('',l.department,depth+1,id,l.v,'detail',a.category||'');
            for(const c of children)account(c,depth+1,id);
            row('Total - '+label,'',depth,parent,a.v,'total');
        }
        const totals={};
        function section(key,label,depth,parent) {
            const v=zero();groups[key].sort(sortAccount);for(const a of groups[key]) add(v,a.v);
            totals[key]=v;const id=row(label,'',depth,parent,v,'group');for(const a of groups[key])account(a,depth+1,id);
            row('Total - '+label,'',depth,parent,v,'total');return v;
        }
        const ordinary=row('Ordinary Income/Expense','',0,null,null,'group');
        section('income','Income',1,ordinary);section('cogs','Cost Of Sales',1,ordinary);
        const gross=add(add(zero(),totals.income),totals.cogs,-1);row('Gross Profit','',1,ordinary,gross,'summary');
        section('expense','Expense',1,ordinary);
        const netOrdinary=add(add(zero(),gross),totals.expense,-1);row('Net Ordinary Income','',0,null,netOrdinary,'summary');
        const other=row('Other Income and Expenses','',0,null,null,'group');
        section('otherincome','Other Income',1,other);section('otherexpense','Other Expense',1,other);
        const netOther=add(add(zero(),totals.otherincome),totals.otherexpense,-1);row('Net Other Income','',0,null,netOther,'summary');
        row('Net Income','',0,null,add(add(zero(),netOrdinary),netOther),'grandtotal');
        return rows;
    }
    function expenseRange(periods,fromId,toId) {
        const posting=periods.filter(p=>p.isyear!=='T'&&p.isquarter!=='T');
        const start=posting.find(p=>String(p.id)===String(fromId)),end=posting.find(p=>String(p.id)===String(toId));
        if(!start||!end)throw new Error('Select valid From and To posting periods.');
        if(start.startdate>end.startdate)throw new Error('From period must not be after To period.');
        const included=posting.filter(p=>p.startdate>=start.startdate&&p.enddate<=end.enddate).sort((a,b)=>a.startdate.localeCompare(b.startdate)||Number(a.id)-Number(b.id));
        if(included.length>24)throw new Error('Select no more than 24 posting periods per report.');
        return {cutoff:end,current:included.map(p=>Number(p.id)),periods:included,currentLabel:start.periodname+' – '+end.periodname};
    }
    // Snapshot of report 456 / LS Income Statement Layout custom Account Order, 2026-11-30.
    // Unlisted new accounts follow the configured accounts in numeric/name order.
    const EXPENSE_ACCOUNT_ORDER = Object.freeze('600100,600110,600140,600150,600160,600170,600180,600190,600200,600300,600400,600500,600900,600800,601000,607100,607000,650000,650003,PST Expenses NB,PST Expenses NS,600000,5840,PST Expenses N/A,PST Expenses ON,602000,602200,603300,604000,604110,604200,605010,605300,605410,606100,606300,608000,608400,609010,609050,609100,609300,610100,690010,608300,690050,690070,600700,601700,605100,605430,609080,609320,690060,692010,650002,PST Expenses NL,PST Expenses PE,603000,603200,603400,604100,604120,605000,605020,605420,606200,608100,609000,609020,609090,609200,610000,690000,690040,690080,691000,600600,602100,605400,690020,601703,601900,605200,606000,608200,609030,609070,603100,609310,690030,690090,692020,600120,650001,601702,601800,694002,600130,601701,694001,694003,609060,692000,694000,601100,609040,693000,QST Expenses QC,PST Expenses YT,PST Expenses NU,PST Expenses NT'.split(','));
    function expenseRows(accounts,source,periods,mode,withCategory=false) {
        const activePeriods=new Set(source.map(x=>String(x.period)));
        const buckets=mode==='total'?[]:periods.filter(p=>activePeriods.has(String(p.id)));
        const columns=['Financial Row','Department: Name',...(withCategory?['Category: Name']:[]),...buckets.map(p=>p.periodname),'Total'];
        const empty=()=>Array(buckets.length+1).fill(0);
        const sum=(a,b)=>{b.forEach((v,i)=>a[i]+=v);return a;};
        const map=new Map(accounts.filter(a=>a.accttype==='Expense').map(a=>[String(a.id),{...a,id:String(a.id),children:[],lines:new Map(),amounts:empty()}]));
        for(const x of source){
            const a=map.get(String(x.account));if(!a)throw new Error('Expense account is missing: '+x.account);
            const key=JSON.stringify([x.department==null?'none':x.department,...(withCategory?[x.classid==null?'none':x.classid]:[])]);
            if(!a.lines.has(key))a.lines.set(key,{name:x.departmentname||'- No Department -',category:x.classname||'- No Category -',amounts:empty()});
            const amounts=a.lines.get(key).amounts,n=number(x.amount),i=buckets.findIndex(p=>String(p.id)===String(x.period));
            if(i>=0)amounts[i]+=n;amounts[amounts.length-1]+=n;
        }
        // Check every displayed period, not just the grand total: offsetting months remain visible.
        for(const a of map.values())for(const [key,line] of a.lines)if(line.amounts.every(n=>n===0))a.lines.delete(key);
        const roots=[];
        for(const a of map.values()){const parent=map.get(String(a.parent));if(parent)parent.children.push(a);else roots.push(a);}
        const seen=new Set(),visiting=new Set();
        const ranks=new Map(EXPENSE_ACCOUNT_ORDER.map((key,i)=>[key,i]));
        const ownRank=a=>ranks.has(String(a.acctnumber||a.accountname))?ranks.get(String(a.acctnumber||a.accountname)):Number.MAX_SAFE_INTEGER;
        const sort=(a,b)=>a.orderRank-b.orderRank||String(a.acctnumber||'').localeCompare(String(b.acctnumber||''),undefined,{numeric:true})||String(a.accountname||'').localeCompare(String(b.accountname||''))||a.id.localeCompare(b.id);
        function roll(a){
            if(visiting.has(a.id))throw new Error('Cycle in account hierarchy.');if(seen.has(a.id))return;
            visiting.add(a.id);for(const l of a.lines.values())sum(a.amounts,l.amounts);
            for(const c of a.children){roll(c);sum(a.amounts,c.amounts);}
            a.active=a.lines.size>0||a.children.some(c=>c.active);
            // Preserve hierarchy: an earlier active descendant brings its ancestor group forward.
            a.orderRank=Math.min(a.lines.size||!a.children.some(c=>c.active)?ownRank(a):Number.MAX_SAFE_INTEGER,...a.children.filter(c=>c.active).map(c=>c.orderRank));
            a.children.sort(sort);visiting.delete(a.id);seen.add(a.id);
        }
        for(const a of map.values())roll(a);
        const rows=[];
        function addRow(id,label,department,depth,parent,amounts,kind,category=''){rows.push({id,label,department,depth,parent,kind,cells:[label,department,...(withCategory?[category]:[]),...(kind==='group'?amounts.map(()=> ''):amounts)]});}
        function emit(a,depth,parent){
            if(!a.active)return;const label=(a.acctnumber?a.acctnumber+' - ':'')+a.accountname,children=a.children.filter(x=>x.active),lines=[...a.lines.entries()].sort((a,b)=>a[1].name.localeCompare(b[1].name)||a[1].category.localeCompare(b[1].category));
            if(!children.length&&lines.length===1){addRow('a:'+a.id,label,lines[0][1].name,depth,parent,lines[0][1].amounts,'detail',lines[0][1].category);return;}
            const id='g:a:'+a.id;addRow(id,label,'',depth,parent,a.amounts,'group');
            for(const [key,l] of lines)addRow('d:'+a.id+':'+key,'',l.name,depth+1,id,l.amounts,'detail',l.category);
            for(const c of children)emit(c,depth+1,id);
            addRow('t:'+a.id,'Total - '+label,'',depth,parent,a.amounts,'total');
        }
        roots.sort(sort).forEach(a=>emit(a,0,null));
        // Native section total style inverts the expense balance; account subtotals stay positive.
        const sectionTotal=empty();for(const a of roots)if(a.active)sum(sectionTotal,a.amounts);
        addRow('summary:operating-expenses','Operating Expenses','',0,null,sectionTotal.map(n=>-n),'grandtotal');
        return {rows,columns};
    }

    function comparisonRange(periods,fromId,toId) {
        const range=expenseRange(periods.filter(p=>p.isadjust!=='T'),fromId,toId);
        const mapped=range.periods.map(p=>periodRanges(periods,p.id).priorCutoff);
        return {...range,prior:mapped.map(p=>Number(p.id)),priorCutoff:mapped[mapped.length-1],priorLabel:mapped[0].periodname+' – '+mapped[mapped.length-1].periodname};
    }
    // Native 465 layout: ordinary income only, Expense grouped by Account then Category.
    function budgetRows(accounts,source,periods,mode,classes=[]) {
        const active=new Set(source.map(x=>String(x.period)));
        const buckets=mode==='total'?[]:periods.filter(p=>active.has(String(p.id)));
        const empty=()=>Array(buckets.length+1).fill(0),sum=(a,b,sign=1)=>{b.forEach((v,i)=>a[i]+=v*sign);return a;};
        const map=new Map(accounts.filter(a=>['Income','COGS','Expense'].includes(a.accttype)).map(a=>[String(a.id),{...a,id:String(a.id),children:[],lines:new Map(),v:empty()}]));
        for(const x of source){const a=map.get(String(x.account));if(!a)throw new Error('Budget account is missing: '+x.account);
            const key=a.accttype==='Expense'?String(x.classid==null?'none':x.classid):'all';
            if(!a.lines.has(key))a.lines.set(key,{label:x.classname||'- No Category -',v:empty()});
            const v=a.lines.get(key).v,n=number(x.amount),i=buckets.findIndex(p=>String(p.id)===String(x.period));if(i>=0)v[i]+=n;v[v.length-1]+=n;
        }
        for(const a of map.values())for(const [key,line] of a.lines)if(line.v.every(n=>n===0))a.lines.delete(key);
        const roots={Income:[],COGS:[],Expense:[]},visiting=new Set(),done=new Set();
        for(const a of map.values()){const p=map.get(String(a.parent));if(p&&p.accttype===a.accttype)p.children.push(a);else roots[a.accttype].push(a);}
        const sort=(a,b)=>String(a.acctnumber||'').localeCompare(String(b.acctnumber||''),undefined,{numeric:true})||a.id.localeCompare(b.id);
        function roll(a){if(visiting.has(a.id))throw new Error('Cycle in account hierarchy.');if(done.has(a.id))return;visiting.add(a.id);for(const l of a.lines.values())sum(a.v,l.v);for(const c of a.children){roll(c);sum(a.v,c.v);}a.active=a.lines.size>0||a.children.some(c=>c.active);a.children.sort(sort);visiting.delete(a.id);done.add(a.id);}
        for(const a of map.values())roll(a);
        const rows=[];
        function row(id,label,depth,parent,v,kind){rows.push({id,label,depth,parent,kind,cells:[label,...(kind==='group'?empty().map(()=> ''):v)]});}
        function account(a,depth,parent){if(!a.active)return;const label=(a.acctnumber?a.acctnumber+' - ':'')+a.accountname,id='g:budget:'+a.id;
            if(a.accttype!=='Expense'&&!a.children.some(c=>c.active)){row('a:'+a.id,label,depth,parent,a.v,'detail');return;}
            row(id,label,depth,parent,a.v,'group');
            if(a.accttype==='Expense') {
                const cm=new Map(classes.map(c=>[String(c.id),{id:String(c.id),label:c.name,parent:c.parent,v:empty(),children:[],active:false}]));
                for(const [key,l] of a.lines){if(!cm.has(key))cm.set(key,{id:key,label:l.label,v:empty(),children:[],active:false});sum(cm.get(key).v,l.v);cm.get(key).active=true;}
                const cr=[];for(const c of cm.values()){const p=cm.get(String(c.parent));if(p)p.children.push(c);else cr.push(c);}
                const seen=new Set();function catRoll(c,path=new Set()){if(path.has(c.id))throw new Error('Cycle in category hierarchy.');if(seen.has(c.id))return;path.add(c.id);for(const d of c.children){catRoll(d,path);sum(c.v,d.v);c.active=c.active||d.active;}path.delete(c.id);seen.add(c.id);}
                for(const c of cm.values())catRoll(c);
                function cat(c,level,par){if(!c.active)return;const kids=c.children.filter(x=>x.active),cid=id+':class:'+c.id;if(kids.length){row(cid,c.label,level,par,c.v,'group');for(const d of kids.sort((a,b)=>a.label.localeCompare(b.label)))cat(d,level+1,cid);const own=a.lines.get(c.id);if(own)row(cid+':own','(Direct)',level+1,cid,own.v,'detail');row(cid+':total','Total - '+c.label,level,par,c.v,'total');}else row(cid,c.label,level,par,c.v,'detail');}
                for(const c of cr.sort((a,b)=>a.label.localeCompare(b.label)))cat(c,depth+1,id);
            } else if(a.lines.size)row(id+':own','(Direct)',depth+1,id,[...a.lines.values()][0].v,'detail');
            for(const c of a.children)account(c,depth+1,id);row('t:'+a.id,'Total - '+label,depth,parent,a.v,'total');
        }
        row('ordinary','Ordinary Income/Expense',0,null,empty(),'group');
        function section(type,label){const v=empty(),list=roots[type].filter(a=>a.active).sort(sort);for(const a of list)sum(v,a.v);if(list.length){row(type,label,1,'ordinary',v,'group');for(const a of list)account(a,2,type);row(type+':total','Total - '+label,1,'ordinary',v,'total');}return v;}
        const income=section('Income','Income'),cogs=section('COGS','Cost Of Sales'),gross=sum(sum(empty(),income),cogs,-1);
        row('gross','Gross Profit',1,'ordinary',gross,'summary');const expense=section('Expense','Expense');
        row('netordinary','Net Ordinary Income',0,null,sum(sum(empty(),gross),expense,-1),'grandtotal');
        return {rows,columns:['Financial Row',...buckets.map(p=>p.periodname),'Total'],decimals:2};
    }
    function visibleRows(rows,collapsed) {
        const hidden=new Set();const closed=new Set(collapsed||[]);
        return rows.filter(r=>{if(r.parent&&(hidden.has(r.parent)||closed.has(r.parent))){hidden.add(r.id);return false;}return true;});
    }
    return {outputNumber,comparisonRange,budgetRows,expenseRange,expenseRows,isDisplayNegative,REPORTS,TYPES,esc,number,zero,add,values,fmt,descendants,periodRanges,buildRows,visibleRows};
});
