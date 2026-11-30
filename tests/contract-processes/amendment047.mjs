// Form evidence only; declare.components gates adoption. No read or reply is inspected.
export function stateShownEvidence(description,components) {
 const fault=Array.isArray(components)&&components.some(component=>
  Object.hasOwn(component??{},'stateShown')&&component.stateShown!=='without-content');
 return {fault:fault?'service.state_shown':null,missingCodes:[]};
}
