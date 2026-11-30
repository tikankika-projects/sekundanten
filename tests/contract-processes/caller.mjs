// Trusted launch/transport observations, not model-provided role or authority.
const labelShape=/^[a-z][a-z0-9-]{0,63}$/;
const refuse=code=>{throw Object.assign(new Error(code),{code});};
export function callerBinding({mode,route,supplied,ownClient=false,clientInfo}={}) {
 const selected=route??(mode==='local'&&ownClient===true?'client':undefined);
 if(mode==='local'&&ownClient===true&&selected!=='client')refuse('CALLER_ROUTE_INVALID');
 if(!['client','shell'].includes(selected))refuse('CALLER_ROUTE_REQUIRED');
 if(supplied!==undefined){if(typeof supplied!=='string'||!labelShape.test(supplied))refuse('CALLER_LABEL_INVALID');return {route:selected,client:supplied};}
 if(mode!=='local'||selected!=='client'||ownClient!==true)refuse('CALLER_LABEL_REQUIRED');
 const name=typeof clientInfo?.name==='string'?clientInfo.name:'';
 const client=name.replace(/[A-Z]/g,c=>c.toLowerCase()).replace(/[^a-z0-9-]+/g,'-').replace(/^[^a-z]+/,'').replace(/-+$/,'').slice(0,64).replace(/-+$/,'');
 return {route:selected,client:labelShape.test(client)?client:'unknown-client'};
}
