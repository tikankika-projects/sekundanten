// Literal binding evidence only; no schema admission or request-form proof.
import {ACTION_POINTER_PATTERN,decodeActionPointer,plainObject} from './declared-actions.mjs';
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const nonBlank=value=>typeof value==='string'&&value.trim().length>0&&value.isWellFormed();
const isLimit=value=>Number.isInteger(value)&&value>=1&&value<=52428800;
const hasReference=value=>['$ref','$dynamicRef','$recursiveRef'].some(key=>Object.hasOwn(value,key));
const segments=value=>typeof value==='string'&&value.length&&(!value.startsWith('/')||ACTION_POINTER_PATTERN.test(value))?
 (value.startsWith('/')?decodeActionPointer(value):[value]):null;
export function stagedUploadEvidence(action,description,tools,container) {
 const valid={fault:null,missingCodes:[]};
 if(description?.uploadAmendment!=='0.0.46'||!Object.hasOwn(action??{},'upload'))return valid;
 let fault=null;
 const missingCodes=new Set(),bad=()=>{fault='service.staged_upload';};
 const upload=object(action.upload)?action.upload:{};
 if(description.filesAmendment!=='0.0.13')bad();
 if(!plainObject(action.upload)||Object.keys(upload).length!==3||
  !['tool','stagedInput','inlineLimit'].every(key=>Object.hasOwn(upload,key)))bad();
 if(!nonBlank(upload.tool)||!nonBlank(upload.stagedInput))bad();
 if(!isLimit(upload.inlineLimit))bad();
 if(action.kind!=='operation')bad();
 // An own args member is a plain object; a fixed input is one of its own keys.
 const args=Object.hasOwn(action,'args')?action.args:{};
 if(!plainObject(args))bad();
 const binding=object(action.fileInput)?action.fileInput:{};
 if(!object(action.fileInput)||!['content','encoding'].every(key=>Object.hasOwn(binding,key))||Object.keys(binding).some(key=>!['content','encoding','name'].includes(key)))bad();
 const targets=[];
 for(const target of Object.values(binding)) {
  const path=segments(target);
  if(!path){bad();continue;}
  if(targets.some(other=>other.every((part,i)=>path[i]===part)||path.every((part,i)=>other[i]===part))||
   plainObject(args)&&Object.hasOwn(args,path[0])||path[0]===action.operationIdField)bad();
  targets.push(path);
 }
 const key=upload.stagedInput;
 if(typeof key==='string') {
  if(key.startsWith('/'))bad();
  if(plainObject(args)&&Object.hasOwn(args,key))bad();
  if(key===action.operationIdField)bad();
  if(targets.some(path=>path.length===1&&path[0]===key))bad();
 }
 if(!Array.isArray(tools))missingCodes.add('TOOL_INVENTORY_MISSING');
 else if(!tools.some(tool=>object(tool)&&tool.name===upload.tool))bad();
 const declaredContainer=object(container)&&container!==description&&[description.scopes,description.components].some(entries=>Array.isArray(entries)&&entries.includes(container));
 if(!declaredContainer)missingCodes.add('UPLOAD_LIMIT_UNPROVEN');
 else {
  const limit=Object.hasOwn(container,'addLimit')?container.addLimit:undefined;
  if(!isLimit(limit)||isLimit(upload.inlineLimit)&&upload.inlineLimit>limit)bad();
 }
 const schema=object(action.inputSchema)?action.inputSchema:null;
 if(!schema)missingCodes.add('ACTION_DECLARATION_MISSING');
 const properties=object(schema?.properties)?schema.properties:null;
 const property=typeof key==='string'&&properties&&Object.hasOwn(properties,key)?properties[key]:null;
 if(schema&&!hasReference(schema)&&object(property)&&!hasReference(property)) {
  const type=Object.hasOwn(property,'type')?property.type:undefined;
  if(typeof type==='string'&&type!=='string'||Array.isArray(type)&&!type.includes('string'))bad();
  else if(type!=='string')missingCodes.add('STAGED_FORM_UNPROVEN');
 } else missingCodes.add('STAGED_FORM_UNPROVEN');
 return {fault,missingCodes:[...missingCodes]};
}
