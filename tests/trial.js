let history=[]
async function report(x){history.push(x);await IOUtils.writeUTF8(testDir+'/status',history.join('\n'))}
async function trial(){
 await report('start '+menus.length+' '+Zotero.DataDirectory.dir)
 if(Zotero.DataDirectory.dir!==testDir+'/data')throw Error('profile')
 await Zotero.uiReadyPromise
 await Zotero.Promise.delay(3700)
 let item=new Zotero.Item('journalArticle')
 item.setField('title','Physics-informed neural networks: A deep learning framework for solving forward and inverse problems involving nonlinear partial differential equations')
 item.setField('date','2019-02-01');item.setField('abstractNote','English abstract')
 await item.saveTx()
 const pdf=await Zotero.Attachments.importFromFile({file:testDir+'/sample.pdf',parentItemID:item.id})
 await report("saved "+pdf.id); await Zotero.Promise.delay(500)
 const win=Zotero.getMainWindow()
 await win.ZoteroPane.selectItem(item.id)
 launch('paper')
 await Zotero.Promise.delay(700)
 const d=panel.document
 await report('ui '+d.getElementById('status')?.textContent+' '+d.querySelectorAll('h3').length)
 d.getElementById('settings').click()
 await report('settings '+d.getElementById('config').value.length)
 d.getElementById('apply').click()
 await Zotero.Promise.delay(350)
 await report(d.getElementById('status').textContent)
 const cfg=config(defaults,false)
 let calls=0
 async function mock(c,k,sys,content,u){
  calls++
  await report('body '+content.length+' '+JSON.stringify(content).length+' '+content[2].image_url.url.slice(0,22))
  if(content.length!==46)throw Error('missing pages')
  return {title:'测试中文题名',abstract:'测试摘要',focus:'定位',features:[{title:'研究特色',why:'原因'}],terms:[{term:'PINN',meaning:'物理信息神经网络'}],route:[{label:'3.2 节',page:6,anchor:'3.2. Discrete time models',why:'测试定位'},{label:'4.1 节',page:8,anchor:'4.1. Continuous time models',why:'测试定位'}],visuals:['(7)','(10)','Fig. 1. Schrodinger equation','Fig. 4. Navier–Stokes equation','Table A.1','unknown999'].map(anchor=>({label:anchor,anchor,page:12,why:'回到原文'})),questions:['有何联系？']}
 }
 const r=await analyze(panel,item,pdf,cfg,false,()=>{},mock)
 await report('anchors '+JSON.stringify([...r.result.route,...r.result.visuals].map(i=>i.page)))
 const r2=await analyze(panel,item,pdf,cfg,false,()=>{},mock)
 await report('calls '+calls)
 for(const review of [false,true]){
  const text=await render(item,pdf,review,r2,cfg.settings)
  const note=await save(item,pdf,text)
  const restored=await Zotero.Items.getAsync(note.id)
  await report([review,restored.parentID,restored.getNote().length,restored.getNote().includes(review?'综述核心':'研究核心'),restored.getNote().includes('page=5'),restored.getNote().includes('摘要原文')].join(' '))
 }
 await report('done')
 panel.close()
}
