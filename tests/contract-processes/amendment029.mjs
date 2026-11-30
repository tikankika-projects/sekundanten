// C29's closed stored-type receipt addition, confined to observed adds.
// No media type is inferred and no supplied reply is changed by these checks.
import {validReceipt,validLookupReply} from './v008.mjs';
import {declarationAtLeast} from './declaration-schema.mjs';
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
function receiptEvidence(receipt,description,request,observedConfirmation) {
 if(receipt?.outcome==='confirmed'&&typeof request?.operationId==='string'&&receipt.operationId!==request.operationId)return null;
 if(!declarationAtLeast(description?.declareAmendment,'0.0.29')||receipt?.outcome!=='confirmed')return receipt;
 if(!Object.hasOwn(receipt,'changes')&&!observedConfirmation)return receipt;
 const changes=receipt.changes,type=changes?.mediaType;
 if(!object(changes)||Object.keys(changes).length!==1||!Object.hasOwn(changes,'mediaType')||
  typeof type!=='string'||type.length>255||!/^[a-z0-9!#$%&'+.^_`|~-]+\/[a-z0-9!#$%&'+.^_`|~-]+$/.test(type))return null;
 if(object(request)&&Object.hasOwn(request,'mediaType')&&type!==request.mediaType)return null;
 const {changes:ignored,...rest}=receipt;
 return rest;
}
export const validAddReceipt=(receipt,description,request,observedConfirmation=false)=>validReceipt(receiptEvidence(receipt,description,request,observedConfirmation));
export function validAddLookupReply(reply,description,request,observedConfirmation=false) {
 if(!object(reply))return validLookupReply(reply);
 return validLookupReply(Object.hasOwn(reply,'receipt')?{...reply,receipt:receiptEvidence(reply.receipt,description,request,observedConfirmation)}:reply);
}
// One probe session owns this evidence. Only its add confirmations establish
// the duty; seeing a historical receipt in lookup establishes no creation.
// Retain only the id and optional supplied type, never the semantic request.
export function addReceiptChecks(description) {
 const confirmed=new Map(),mismatched=new WeakSet();
 return {
  observeConfirmation(receipt,request) {
   if(receipt?.outcome!=='confirmed'||typeof request?.operationId!=='string')return;
   // Keep a fault on this observed reply without retaining its payload or
   // falsely establishing confirmation for either operation id.
   if(receipt.operationId!==request.operationId){mismatched.add(receipt);return;}
   if(declarationAtLeast(description?.declareAmendment,'0.0.29')&&!confirmed.has(request.operationId))
    confirmed.set(request.operationId,Object.hasOwn(request,'mediaType')?{mediaType:request.mediaType}:undefined);
  },
  validReceipt(receipt,request) {
   if(mismatched.has(receipt))return validReceipt(null);
   return validAddReceipt(receipt,description,request??confirmed.get(receipt?.operationId),confirmed.has(receipt?.operationId));
  },
  validLookupReply(reply,request) {
   if(mismatched.has(reply?.receipt))return validLookupReply({...reply,receipt:null});
   return validAddLookupReply(reply,description,request??confirmed.get(reply?.receipt?.operationId),confirmed.has(reply?.receipt?.operationId));
  }
 };
}
