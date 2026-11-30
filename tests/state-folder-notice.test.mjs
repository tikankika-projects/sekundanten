import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';

for(const platform of ['win32','darwin','linux'])test(`state-folder facts on both declared surfaces are true for ${platform}`,()=>{
  const result=spawnSync(process.execPath,['--input-type=module','-e',`
    Object.defineProperty(process, 'platform', {value: ${JSON.stringify(platform)}});
    const {stateFolderNotice} = await import(${JSON.stringify(new URL('../dist/person-texts.js',import.meta.url).href)});
    const {serviceIntroduction} = await import(${JSON.stringify(new URL('../dist/shell-declarations.js',import.meta.url).href)});
    console.log(JSON.stringify({stateFolderNotice, dataLocationText: serviceIntroduction.dataLocationText}));
  `],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const {stateFolderNotice,dataLocationText}=JSON.parse(result.stdout);
  for(const language of ['sv','en']){
    const text=stateFolderNotice[language];
    assert.doesNotMatch(text,/startup refuses|starten.*stoppas|select the old folder|ange den gamla mappen/i);
    if(platform==='win32'){
      assert.equal(text,language==='en'
        ? 'Sekundanten has a separate settings folder on the computer. Your study files stay in your chosen study folder. Technical diagnostics are stored separately from the study folder.'
        : 'Sekundanten har en separat inställningsmapp på datorn. Dina studiefiler ligger i den studiemapp du har valt. Teknisk diagnostik lagras separat från studiemappen.');
      assert.doesNotMatch(text,/former|nothing is read or moved|gamla|ingenting läses eller flyttas/i);
    }else{
      assert.match(text,language==='en'?/default.*does not (use|read).*former|former.*ignored/i:/standard.*använder inte.*gamla/i);
      assert.match(text,language==='en'?/nothing is read or moved/i:/ingenting läses eller flyttas/i);
    }
    assert.ok(dataLocationText[language].includes(text));
  }
});
