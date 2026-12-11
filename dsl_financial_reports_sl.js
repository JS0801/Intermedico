/**
 * @NApiVersion 2.1
 * @NScriptType Suitelet
 * @NModuleScope SameAccount
 * DSL custom financial reports. Initial report: native reference 466.
 * Deploy internally, execute as Current Role, and reconcile before releasing.
 */
define(['N/runtime','N/url','N/log','./dsl_report_data','./dsl_report_ui','./dsl_report_export','./dsl_report_core'],
(runtime,url,log,data,ui,exp,core)=>{
    'use strict';
    const KEYS=['report','period','context','consolidated','category','department','subsidiary','book','fromperiod','toperiod','columns'];
    function onRequest(context) {
        const req=context.request,res=context.response;
        const script=runtime.getCurrentScript();
        const actionUrl=url.resolveScript({scriptId:script.id,deploymentId:script.deploymentId,returnExternalUrl:false});
        res.setHeader({name:'Cache-Control',value:'no-store'});
        let opt={periods:[],subsidiaries:[],departments:[],categories:[],books:[]},params={},model=null;
        try {
            const user=runtime.getCurrentUser();if(Number(user.id)<=0)throw new Error('Sign in to NetSuite to use this report.');
            for(const k of KEYS){const v=req.parameters[k];if(v!=null){if(String(v).length>100)throw new Error('Invalid filter value.');params[k]=String(v);}}
            if(params.report&&!core.REPORTS[params.report])throw new Error('Select a configured report.');
            if(params.report)opt=data.options();
            const definition=core.REPORTS[params.report];
            if(definition&&definition.defaultDepartment&&req.parameters.action==='select'){const d=opt.departments.find(x=>x.name===definition.defaultDepartment);params.department=d?String(d.id):'';params.columns='period';}
            if(!params.context){const d=opt.subsidiaries.find(s=>s.name===((definition&&definition.defaultContext)||'BIO-DSL Holdings Inc.'));params.context=d?String(d.id):'';}
            if(!params.category){const c=opt.categories.find(c=>c.name==='Legacy');params.category=c?String(c.id):'';}
            if(!params.book){const b=opt.books.find(b=>b.isprimary==='T');params.book=b?String(b.id):'';}
            if(!params.consolidated)params.consolidated=(definition&&definition.defaultScope)||'T';
            const action=req.parameters.action||'';
            if(action&&!['select','load','excel','pdf'].includes(action))throw new Error('Unknown report action.');
            if(action&&action!=='select') {
                model=data.load(params,opt);
                if(action==='excel'||action==='pdf') {
                    let rows=model.rows;
                    if(req.parameters.scope==='visible') {
                        const raw=String(req.parameters.collapsed||'[]');if(raw.length>100000)throw new Error('Too many collapsed rows.');
                        const collapsed=JSON.parse(raw);if(!Array.isArray(collapsed)||collapsed.some(v=>typeof v!=='string'))throw new Error('Invalid expansion selection.');
                        rows=core.visibleRows(rows,collapsed);
                    }
                    exp.download(res,model,action,rows);return;
                }
            }
            res.setHeader({name:'Content-Type',value:'text/html; charset=UTF-8'});
            res.write({output:ui.html({action:actionUrl,opt,params,model})});
        } catch(err) {
            log.error({title:'DSL financial report failed',details:{name:err.name,message:err.message,filters:params}});
            res.setHeader({name:'Content-Type',value:'text/html; charset=UTF-8'});
            res.write({output:ui.html({action:actionUrl,opt,params,error:'Unable to load report: '+String(err.message||err)})});
        }
    }
    return {onRequest};
});
