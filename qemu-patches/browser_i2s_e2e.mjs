import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const mode = process.argv[2]; // tx | rx
const fw = fs.readFileSync(`/downloads/run/esp32s3-i2s-fixtures/out/${mode==='tx'?'tx_sine_16':'rx_mic'}.flash.bin`).toString('base64');
const b = await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox']});
const p = await b.newPage(); await p.setViewport({width:1600,height:1000});
p.on('console',m=>{const t=m.text(); if(/i2s|Esp32Bridge|WirePin|error/i.test(t)) console.log('[page]',t.slice(0,220))});
p.on('pageerror',e=>console.log('[pageerror]',String(e).slice(0,200)));
await p.goto('http://127.0.0.1:5173/editor',{waitUntil:'networkidle2',timeout:60000}).catch(e=>console.log('goto',e.message));
await p.evaluate(()=>{[...document.querySelectorAll('button')].filter(b=>/got it/i.test(b.textContent)).forEach(b=>b.click());});
await new Promise(r=>setTimeout(r,500));
const setup = await p.evaluate(async({mode,fw})=>{
  const m=await import('/src/store/useSimulatorStore.ts'); const S=m.useSimulatorStore;
  const id=S.getState().addBoard('esp32-s3',100,200,'s3');
  const part = mode==='tx' ? {mid:'max98357a', pins:{BCLK:'GPIO5',LRC:'GPIO6',DIN:'GPIO7'}} : {mid:'inmp441', pins:{SCK:'GPIO15',WS:'GPIO16',SD:'GPIO17'}};
  S.getState().addComponent({id:'part1',metadataId:part.mid,x:600,y:200,properties:{}});
  for (const [pn,gp] of Object.entries(part.pins)) S.getState().addWire({id:'w'+pn,start:{componentId:'part1',pinName:pn,x:0,y:0},end:{componentId:id,pinName:gp,x:0,y:0},waypoints:[],color:'#0f0'});
  S.getState().compileBoardProgram(id, fw);
  return {id, comps:S.getState().components.length, wires:S.getState().wires.length};
},{mode,fw});
console.log('setup',JSON.stringify(setup));
await new Promise(r=>setTimeout(r,1500));
await p.evaluate(async(id)=>{const m=await import('/src/store/useSimulatorStore.ts'); m.useSimulatorStore.getState().startBoard(id);},setup.id);
for (let i=0;i<6;i++){ await new Promise(r=>setTimeout(r,3000));
  const st = await p.evaluate(()=>{ const out=[]; const all=[];const walk=(r)=>r.querySelectorAll('*').forEach(e=>{all.push(e); if(e.shadowRoot) walk(e.shadowRoot);}); walk(document); all.forEach(e=>{ if(e.tagName.startsWith('VELXIO-')) out.push({tag:e.tagName, last:e.lastOutput?{peakV:e.lastOutput.peakV,rmsV:e.lastOutput.rmsV,fs:e.lastOutput.sampleRate,active:e.lastOutput.active,reason:e.lastOutput.reason,hz:(()=>{const v=e.lastOutput.volts;let z=0;for(let i=1;i<v.length;i++)if(v[i-1]<0&&v[i]>=0)z++;return +(z/(v.length/e.lastOutput.sampleRate)).toFixed(0)})()}:null, level:e.level}); }); return out; });
  console.log(i, JSON.stringify(st)); }
console.log('SERIAL', (await p.evaluate(()=>document.body.innerText.split('\n').filter(l=>/I2S_/.test(l)).slice(-3).join(' | '))));
await p.screenshot({path:`/tmp/e2e_${mode}.png`});
await b.close();
