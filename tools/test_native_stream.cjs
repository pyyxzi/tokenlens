'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');
const {randomUUID} = require('node:crypto');
const {setImmediate: tick} = require('node:timers/promises');
const adapter = fs.readFileSync(path.join(__dirname, '../frontend/native.js'), 'utf8');

function desktop(onAck) {
  const requests = new Map(), cancelled = [], acks = [];
  const invoke = async (cmd, args) => {
    const {id} = args;
    if (cmd === 'service_request') {
      requests.set(id, args.onChunk);
      return {status:200, headers:{'Content-Type':'text/event-stream'}};
    }
    if (cmd === 'service_cancel') {cancelled.push(id);return;}
    assert.equal(cmd,'service_ack');
    acks.push(args);
    return onAck?.(args);
  };
  const window = {fetch:async()=>assert.fail('unexpected network request'),
    __TAURI__:{core:{invoke,Channel:class{}},event:{listen:async()=>{}}}};
  const document = {documentElement:{lang:'zh-CN'},dispatchEvent(){},addEventListener(){}};
  vm.runInNewContext(adapter, {window,document,Response,ReadableStream,DOMException,URL,CustomEvent,
    crypto:{randomUUID},Uint8Array,atob,setTimeout,clearTimeout,queueMicrotask}, {filename:'native.js'});
  async function open(action='chat', signal, path='/api/assistant/stream') {
    const response = await window.fetch(path,{method:'POST',body:JSON.stringify({action}),signal});
    const id = [...requests.keys()].at(-1);
    const send = m=>requests.get(id).onmessage(m);
    const chunk = (seq, data)=>send({kind:'chunk',seq,data:Buffer.from(data).toString('base64')});
    return {id, response, chunk, send};
  }
  return {open,requests,acks,cancelled};
}
const frame = obj=>'data: '+JSON.stringify(obj)+'\n\n';

for (const action of ['chat', 'weekly', 'monthly']) {
  test(action + ': streamed bursts cannot race confirmations or lose UTF-8 data', async () => {
    let busy = false, collisions = 0, confirmed = 0;
    const host = desktop(async ({seq}) => {
      // A later invoke can otherwise enter the native handler before its predecessor.
      if (busy) { collisions++; throw Error('invalid response acknowledgement'); }
      busy = true;
      await tick();
      confirmed = seq;
      busy = false;
    });
    const stream = await host.open(action);
    const payload = frame({type:'task',task_id:'local'}) +
      frame({type:'content',text:'含中文的流式回复'.repeat(120)}) +
      frame({type:'result',ok:true,action}) + frame({type:'done'});
    const wire = Buffer.from(payload);
    const received = stream.response.text();
    const width = 13;
    let seq = 0;
    for (let start = 0; start < wire.length; start += width * 8) {
      const end = Math.min(start + width * 8, wire.length);
      for (let offset = start; offset < end; offset += width) {
        stream.chunk(++seq,wire.subarray(offset, offset+width));
      }
      for (let i=0; i<8 && confirmed<seq; i++) await tick();
      assert.equal(confirmed,seq);
    }
    stream.send({kind:'end'});
    assert.equal(await received,payload);
    assert.equal(collisions,0);
    assert.ok(host.acks.length < seq);
    assert.equal(host.cancelled.length,0);
    assert.equal(host.requests.size,1);
  });
}

test('unread data remains subject to the response window', async () => {
  const host=desktop(), stream=await host.open();
  stream.chunk(1, Buffer.alloc(65536, 65));
  stream.chunk(2, 'B');
  await tick();
  assert.deepEqual(host.acks.map(x=>x.seq), [1]);
  const read=stream.response.text();
  await tick();
  assert.deepEqual(host.acks.map(x=>x.seq), [1,2]);
  stream.send({kind:'end'});
  assert.equal(await read,'A'.repeat(65536)+'B');
});

test('only retry a lost acknowledgement, never a generation', async () => {
  let calls=0;
  const host=desktop(async()=>{if(++calls===1)throw Error('lost reply');});
  const stream=await host.open();
  stream.chunk(1,'a');stream.chunk(2,'b');
  await tick();
  stream.send({kind:'end'});
  assert.equal(await stream.response.text(),'ab');
  assert.deepEqual(host.acks.map(a=>a.seq),[1,1,2]);
  assert.equal(host.requests.size,1);
  assert.deepEqual(host.cancelled,[]);
});

test('a failing stream does not cancel another request or hide the original error',async()=>{
  const host=desktop(async ({id})=>{if(id===chat.id)throw Error('closed');});
  const chat=await host.open('chat'), report=await host.open('monthly');
  const failure=assert.rejects(chat.response.text(),/本地传输中断/);
  chat.chunk(1,'part');report.chunk(1,'report');
  await failure;
  report.send({kind:'end'});
  assert.equal(await report.response.text(),'report');
  assert.deepEqual(host.cancelled,[chat.id]);
  assert.equal(host.acks.filter(x=>x.id===chat.id).length,2);
});

test('abort stops pending acknowledgements and preserves the abort reason',async()=>{
  let reject;
  const host=desktop(()=>new Promise((_,bad)=>{reject=bad;}));
  const ac=new AbortController(), stream=await host.open('chat',ac.signal);
  const failure=assert.rejects(stream.response.text(),{name:'AbortError'});
  stream.chunk(1,'one');stream.chunk(2,'two');
  ac.abort();reject(Error('late acknowledgement'));
  await failure;await tick();
  assert.deepEqual(host.cancelled,[stream.id]);
  assert.equal(host.acks.length,1);
});

test('late acknowledgement errors cannot overwrite an end or backend error',async()=>{
  for (const error of [false,true]) {
    let reject;
    const host=desktop(()=>new Promise((_,bad)=>{reject=bad;}));
    const stream=await host.open();
    stream.chunk(1,'answer');
    stream.send(error?{kind:'error',message:'upstream failed'}:{kind:'end'});
    reject(Error('late acknowledgement'));
    if(error)await assert.rejects(stream.response.text(),/upstream failed/);
    else assert.equal(await stream.response.text(),'answer');
    assert.equal(host.acks.length,1);
  }
});

test('a gap in data is rejected before credit is granted',async()=>{
  const host=desktop(),stream=await host.open();
  stream.chunk(2,'missing first');
  await assert.rejects(stream.response.text(),/顺序异常/);
  assert.equal(host.acks.length,0);
  assert.deepEqual(host.cancelled,[stream.id]);
});

test('synthetic desktop responses carry no acknowledgement credit',async()=>{
  const host=desktop(),stream=await host.open(null,undefined,'/api/desktop/status');
  stream.chunk(0,'{"visible":true}');
  stream.send({kind:'end'});
  assert.deepEqual(await stream.response.json(),{visible:true});
  assert.equal(host.acks.length,0);
});
