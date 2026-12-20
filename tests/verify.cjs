const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict')
let count=0
const Zotero={HTTP:{async request(method,url,opts){
 count++;assert.equal(method,'POST');assert.equal(opts.followRedirects,false)
 let payload=JSON.parse(opts.body)
 assert.equal(payload.messages.length,2);assert.equal(payload.response_format.type,'json_object')
 return {responseText:JSON.stringify({usage:{total_tokens:87},choices:[{finish_reason:'stop',message:{content:'{"good":true}'}}]})}
}}}
vm.runInNewContext(fs.readFileSync('src/bootstrap.js','utf8')+`
;(async()=>{
 for(const p of Object.keys(providers)){
  let cfg=config(defaults,false);cfg.provider=p;let u=[]
  let r=await request(cfg,'demo','JSON','sample',u);assert.equal(u[0],87);assert(r.good)
 }
 assert(!validBatch([{page:1,evidence:'one'},{page:1,evidence:'two'}],0,2))
 assert(validBatch([{page:2,evidence:'two'},{page:1,evidence:'one'}],0,2))
 assert.throws(()=>policy({libraryID:1,getTags:()=>[{tag:'#confidential'}]}))
 assert.throws(()=>config(defaults.replace('deepseek-flash',''),true))
 assert.throws(()=>clean({},[]))
 assert.equal(verify({route:[{label:'A',why:'B',anchor:'Table A.1'}]},['as in Table A.1', 'Table A.1', 'Table A.10']).route[0].page,2)
 console.log('passed')
})()`,{Zotero,TextEncoder,console,assert}).then(()=>assert.equal(count,3))
