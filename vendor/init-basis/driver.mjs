// JSON stdin harness; home, rootLimits, failAfter, crashAfter, askHost, confirmFrom, approved, appear, appearDuringAsk and remove are test instrumentation, never MCP arguments.
// The single form {config, request, operation} replies {reply, events}. The sequence form {config, operations:[...]} runs
// each operation in turn in this one process and replies {results:[{reply, events}, ...]}, so a token can round-trip.
// The operations context and describe_context take {root, declaration, request} and call the context runner; a thrown configuration error replies {thrown}.
import * as basis from './basis.mjs';
import {writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
let input=''; for await(const part of process.stdin) input+=part;
const value=JSON.parse(input);let config=value.config;
// A fixture home isolates proposals from the operator's own home.
if(value.home !== undefined) process.env.HOME=value.home;
// Fixture root limits stand in for the platform's system folders and volumes, test-only as the home is.
if(value.rootLimits !== undefined) basis.ROOT_LIMITS[process.platform]=value.rootLimits;
// Fabricated service code: presentation is outside the stable creation declaration.
function serviceRoutePresentation(reply, declared, route) {
  if(!declared?.routes.includes(route) || reply.thrown) return reply;
  return reply.component ? {...reply,component:{...reply.component,...declared.data}} : {...reply,...declared.data};
}
async function run({request,operation,failAfter,crashAfter,askHost,confirmFrom,root,declaration,approved,approvedValue,captureApprovals,captureQuestions,mutateDuringAsk,appearDuringAsk,configPatch,replaceConfig,legacyPointer,appear,route,routePresentation,remove},results) {
  if(configPatch) {if(replaceConfig) config={...config,...configPatch};else Object.assign(config,configPatch);}
  const events=[], approvalCalls=[], questions=[];
  const mutateQuestion=question=>{config.language='en';const entry=operation==='context'?config.questionText:config.personTexts.questions[question.purpose??'location'];entry.fr='Changed while the question was open.';};
  // confirmFrom names an earlier operation whose reply carried a token; that token becomes this request's confirmation.
  if(confirmFrom !== undefined) request={...request,confirm:results[confirmFrom].reply.confirmation?.token};
  if(operation === 'context' || operation === 'describe_context') {
    const context=await import('./context.mjs');
    // remove takes paths under the root away before the call; appear writes a file when the runner reaches the named step.
    for(const p of remove ?? []) await rm(join(root,p));
    const hooks={route,async afterStep(step){events.push(step);if(appear?.at===step) await writeFile(join(root,appear.path),appear.text);if(step===failAfter) throw new Error('Fabricated interruption');}};
    // askHost stands in for a host's elicitation: the documents asked about are recorded as an event; 'raise' makes the hook fail.
    if(askHost !== undefined) hooks.askHost=async question=>{questions.push(question);events.push('ask:'+question.documents.map(d=>d.id).join(','));if(askHost === 'raise') throw new Error('Fabricated host failure');if(mutateDuringAsk) mutateQuestion(question);return askHost;};
    // approved lists the documents the person has approved; 'raise' makes the callback fail.
    if(approved !== undefined || approvedValue !== undefined) hooks.approved=async id=>{approvalCalls.push(id);if(approved === 'raise') throw new Error('Fabricated approval failure');return approved !== undefined ? approved.includes(id) : approvedValue;};
    let reply;
    try {reply=operation === 'context' ? await context.initContext(config,root,declaration ?? value.declaration,request,hooks) : await context.describeContext(config,root,declaration ?? value.declaration,hooks);}
    catch(error) {reply={thrown:error.message};}
    reply=serviceRoutePresentation(reply,routePresentation,route??'claude');
    return {reply,events,...(captureApprovals?{approvalCalls}:{}),...(captureQuestions?{questions}:{})};
  }
  // askHost stands in for a host's elicitation: a fabricated answer, the asked path recorded as an event; 'raise' makes the hook fail.
  // A purpose the host is asked for (a repeat asks to remember the workspace) is recorded as its own event.
  for(const p of remove ?? []) await rm(join(request?.location ?? config.boxRoot,p));
  const hook=askHost === undefined ? {} : {async askHost(question) {questions.push(question);const {path,purpose}=question;events.push('ask:'+path); if(purpose !== undefined) events.push('purpose:'+purpose); if(askHost === 'raise') throw new Error('Fabricated host failure'); if(mutateDuringAsk) mutateQuestion(question);if(appearDuringAsk) await writeFile(appearDuringAsk.path,appearDuringAsk.text);return askHost;}};
  // On init, appear writes a file at its absolute fixture path when the basis reaches the named step.
  const reply=operation === 'describe' ? await basis.describeWorkspace(config,request) : operation === 'pointer' ? await basis.readPointer(request.stateDir,request.allowedRoot,request.marker,legacyPointer?undefined:config)
    : await (operation === 'upgrade' ? basis.upgradeWorkspace : basis.initWorkspace)(config,request,{...hook,async afterStep(step){events.push(step);if(step===crashAfter) process.exit(73);if(appear?.at===step) await writeFile(appear.path,appear.text);if(step===failAfter) throw new Error('Fabricated interruption');}});
  return {reply,events,...(captureQuestions?{questions}:{})};
}
if(Array.isArray(value.operations)) {
  const results=[]; for(const operation of value.operations) results.push(await run(operation,results));
  process.stdout.write(JSON.stringify({results})+'\n');
} else process.stdout.write(JSON.stringify(await run(value,[]))+'\n');
