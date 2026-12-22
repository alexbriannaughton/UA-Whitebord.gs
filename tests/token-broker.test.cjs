const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
function fixture(){
 const values=new Map();let requests=0;let sent;const secretRequests=[];
 const credential={token:'Bearer shared',expiresAt:new Date(Date.now()+3600000).toISOString()};
 const cache={get:k=>values.get(k)||null,put:(k,v)=>values.set(k,v)};
 const context=vm.createContext({Date,JSON,Math,Error,
 CacheService:{getScriptCache:()=>cache},
 PropertiesService:{getScriptProperties:()=>({getProperty:k=>({ezyvet_token_broker_url:'https://example.supabase.co/functions/v1/ezyvet-token-broker',gcp_id:'fixture-project',ezyvet_token_broker_secret_name:'broker-key'})[k]||null})},
 ScriptApp:{getOAuthToken:()=> 'google-fixture'},
 Utilities:{base64Decode:s=>Buffer.from(s,'base64'),newBlob:bytes=>({getDataAsString:()=>Buffer.from(bytes).toString('utf8')})},
 observeExternalCall:(_,fn)=>fn(),
 UrlFetchApp:{fetch:(url,options)=>{
   if(url.startsWith('https://secretmanager.googleapis.com/')) {
     secretRequests.push({url,options});return {getResponseCode:()=>context.secretStatus||200,getContentText:()=>JSON.stringify({payload:{data:Buffer.from('secret').toString('base64')}})};
   }
   requests++;sent=JSON.parse(options.payload);return {getResponseCode:()=>200,getContentText:()=>JSON.stringify(credential)};
 }}});
 vm.runInContext("const TOKEN_NAME='broker';let token;let tokenCredential;"+fs.readFileSync(path.join(__dirname,'../src/Config.js'),'utf8'),context);
 return {context,values,credential,secretRequests,get requests(){return requests;},get sent(){return sent;}};
}
test('valid cache hit and runtime hit require no broker request',()=>{
 const f=fixture();f.values.set('broker',JSON.stringify(f.credential));
 assert.equal(vm.runInContext('getToken()',f.context),'Bearer shared');
 assert.equal(vm.runInContext('getToken()',f.context),'Bearer shared');assert.equal(f.requests,0);assert.equal(f.secretRequests.length,0);
});
test('cache eviction retrieves existing token without rejected token',()=>{
 const f=fixture();vm.runInContext('getToken()',f.context);assert.equal(f.requests,1);assert.deepEqual(f.sent,{});
});
test('401 forwards exact rejected token; newer cached token avoids broker',()=>{
 const f=fixture();vm.runInContext("token='Bearer old';updateToken()",f.context);
 assert.deepEqual(f.sent,{rejectedToken:'Bearer old'});
 f.values.set('broker',JSON.stringify({...f.credential,token:'Bearer newer'}));
 assert.equal(vm.runInContext('updateToken()',f.context),'Bearer newer');assert.equal(f.requests,1);
});
test('expired runtime and cache token cannot bypass broker',()=>{
 const f=fixture();f.values.set('broker',JSON.stringify({...f.credential,expiresAt:new Date(0).toISOString()}));
 vm.runInContext("tokenCredential={token:'Bearer expired',expiresAt:new Date(0).toISOString()};getToken()",f.context);assert.equal(f.requests,1);
});
test('cache write failure preserves the successfully retrieved token',()=>{
 const f=fixture();vm.runInContext("CacheService.getScriptCache().put=()=>{throw Error('cache unavailable')}",f.context);
 assert.equal(vm.runInContext('getToken()',f.context),'Bearer shared');assert.equal(f.requests,1);
});
test('cold path reads the dedicated Secret Manager secret using Google identity',()=>{
 const f=fixture();assert.equal(vm.runInContext('getToken()',f.context),'Bearer shared');
 assert.equal(f.secretRequests.length,1);assert.equal(f.requests,1);
 assert.equal(f.secretRequests[0].url,'https://secretmanager.googleapis.com/v1/projects/fixture-project/secrets/broker-key/versions/latest:access');
 assert.equal(f.secretRequests[0].options.headers.Authorization,'Bearer google-fixture');
});
test('Secret Manager rejection stops before broker or sheet activity',()=>{
 const f=fixture();f.context.secretStatus=403;
 assert.throws(()=>vm.runInContext('getToken()',f.context),/broker credential unavailable/);
 assert.equal(f.requests,0);
});
test('warm cached token remains available when Secret Manager is unavailable',()=>{
 const f=fixture();f.context.secretStatus=403;f.values.set('broker',JSON.stringify(f.credential));
 assert.equal(vm.runInContext('getToken()',f.context),'Bearer shared');assert.equal(f.secretRequests.length,0);
});

// Local room replay: actual ezyVet read/retry and room-population functions;
// spreadsheet, speaker and remote services are synthetic and cannot reach Google.
function roomFixture({brokerDown=false,stale=false}={}) {
 const f=fixture();let calls=0,writes=0;const auth=[];const urls=[];
 f.values.set('broker',JSON.stringify({...f.credential,token:stale?'Bearer old':f.credential.token}));
 f.context.syntheticFetch=(url,options)=>{
   calls++;auth.push(options.headers.authorization);urls.push(url);
   if(stale && options.headers.authorization==='Bearer old')return {getResponseCode:()=>401,getContentText:()=>'{"error":"expired"}'};
   const item=url.includes('/animal?')?{animal:{name:'Synthetic Pet',species_id:'1',is_hostile:'0'}}:{contact:{last_name:'Fixture'}};
   return {getResponseCode:()=>200,getContentText:()=>JSON.stringify({items:[item]})};
 };
 f.context.recordRoomWrite=()=>{writes++;};
 vm.runInContext(`
   const EV_PROXY='https://synthetic.invalid';const SPECIES_MAP={'1':'Canine'};
   observedApiLabel=()=> 'synthetic';logObservedEvent=()=>{};const SITE_PREFIX='https://synthetic.invalid';
   UrlFetchApp.fetchAll=(requests)=>requests.map(r=>syntheticFetch(r.url,r));
   ${brokerDown?"UrlFetchApp.fetch=()=>{throw Error('synthetic broker outage')};":''}
 `+fs.readFileSync(path.join(__dirname,'../src/Helpers/Fetch.js'),'utf8')+'\n'+fs.readFileSync(path.join(__dirname,'../src/Webhook-Actions/MoveToRoom.js'),'utf8')+`
   getRoomColor=()=> 'synthetic';convertEpochToUserTimezone=()=> 'test time';
   simpleTextToRichText=x=>x;makeLink=x=>x;techText=()=>'';
   deleteFromWaitlist=()=>{};playRoomPopulatedSound=()=>{throw Error('Parked YoLink playback reached');};
   function replayRoom(){
     const [name,species,last]=getAnimalInfoAndLastName(7,8);
     const range={offset(){return this;},setBackground(){},setRichTextValues(rows){
       if(!rows[1][0].includes('Synthetic Pet'))throw Error('wrong animal');recordRoomWrite();
     }};
     populateEmptyRoom({modified_at:1,consult_id:9,description:'Fixture',type_id:1,status_id:18},
       range,name+' '+last,'CH',Array(8).fill(''),false);
   }
 `,f.context);
 return {...f,get ezyvetCalls(){return calls;},get writes(){return writes;},auth,urls};
}
test('room replay: valid cache preserves room write during complete broker outage',()=>{
 const f=roomFixture({brokerDown:true});vm.runInContext('replayRoom()',f.context);
 assert.equal(f.writes,1);assert.equal(f.ezyvetCalls,2);
 assert.equal(f.urls[0],'https://synthetic.invalid/v1.1/animal?id=7');
 assert.equal(f.urls[1],'https://synthetic.invalid/v1/contact/8');
});
test('room replay: rejected cache retrieves shared token and retries before write',()=>{
 const f=roomFixture({stale:true});vm.runInContext('replayRoom()',f.context);
 assert.equal(f.writes,1);assert.equal(f.ezyvetCalls,4);
 assert.deepEqual(f.auth,['Bearer old','Bearer old','Bearer shared','Bearer shared']);
});
test('room replay: broker outage with no valid token leaves sheet untouched',()=>{
 const f=roomFixture({brokerDown:true});f.values.clear();
 assert.throws(()=>vm.runInContext('replayRoom()',f.context),/synthetic broker outage/);
 assert.equal(f.writes,0);assert.equal(f.ezyvetCalls,0);
});

test('live cache startup ignores missing NDA dates with warm or cold resource caches',()=>{
 for(const warmResourceMap of [true,false]) {
  const requested=[];let resourceFetches=0;let summary;
  const map={'60':'White Center'};
  const context=vm.createContext({JSON,
   CacheService:{getScriptCache:()=>({getAll:keys=>{
    requested.push(...keys);
    return warmResourceMap?{ezyvet_resource_to_ua_loc:JSON.stringify(map)}:{};
   }})},
   setObservedSummary:(_,value)=>{summary=value;},getToken:()=> 'Bearer shared',
   fetchAndBuildEzyVetResourceMap:()=>{resourceFetches++;return map;},
   epochRangeForFutureDay:()=>{throw Error('Parked NDA date lookup reached');},
   fetchAndParse:()=>{throw Error('Unexpected appointment API request');},
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../src/ScriptCache.js'),'utf8'),context);
  vm.runInContext('getCacheVals()',context);
  assert.deepEqual(requested,['ezyVet_broker_token_v1','ezyvet_resource_to_ua_loc']);
  assert.equal(vm.runInContext('token',context),'Bearer shared');
  assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(ezyVetResourceToUaLoc)',context)),map);
  assert.equal(resourceFetches,warmResourceMap?0:1);
  assert.equal(summary.ndaDateLookupsEnabled,false);
 }
});

// Cursor requests must retain the scope of the original animal lookup.
function animalPagesFixture(reply) {
 const urls=[];
 const context=vm.createContext({Date,JSON,Math,Error,Set,encodeURIComponent,console,
  getToken:()=> 'Bearer fixture',updateToken:()=> 'Bearer renewed',
  observedApiLabel:()=> 'fixture',observeExternalCall:(_,fn)=>fn(),logObservedEvent:()=>{},
  UrlFetchApp:{fetch:(url,options)=>{
   urls.push({url,authorization:options.headers.authorization});return reply(url,urls.length);
  }},Utilities:{sleep:()=>{}},
 });
 vm.runInContext("const EV_PROXY='https://synthetic.invalid';let token;"+
  fs.readFileSync(path.join(__dirname,'../src/Helpers/Fetch.js'),'utf8'),context);
 return {context,urls};
}
function animalResponse(id,cursor,status=200) {
 return {getResponseCode:()=>status,getContentText:()=>JSON.stringify({items:[{animal:{id}}],meta:{next_token:cursor}})};
}
test('animal cursor continuation retains contact filter and page size',()=>{
 const f=animalPagesFixture((_,n)=>animalResponse(String(n),n===1?'next+&cursor':null));
 const result=vm.runInContext("fetchAndParse('https://synthetic.invalid/v1.1/animal?contact_id=7&active=1&page_size=1')",f.context);
 assert.deepEqual(Array.from(result.items,x=>x.animal.id),['1','2']);
 const second=new URL(f.urls[1].url);
 assert.equal(second.searchParams.get('contact_id'),'7');assert.equal(second.searchParams.get('active'),'1');
 assert.equal(second.searchParams.get('page_size'),'1');assert.equal(second.searchParams.get('next_token'),'next+&cursor');
});
test('animal paging fails closed on a repeating cursor or page limit',()=>{
 for(const repeat of [true,false]) {
  const f=animalPagesFixture((_,n)=>animalResponse('1',repeat?'same':String(n)));
  assert.throws(()=>vm.runInContext("fetchAndParse('https://synthetic.invalid/v1.1/animal?id=1')",f.context),repeat?/Repeated/:/exceeds 32/);
  assert.equal(f.urls.length,repeat?2:32);
 }
});
test('animal continuation 401 retries the same filtered URL with the recovered token',()=>{
 const f=animalPagesFixture((_,n)=>n===2?animalResponse('ignored',null,401):animalResponse(n===1?'1':'2',n===1?'second':null));
 let current='Bearer old';f.context.getToken=()=>current;f.context.updateToken=()=>{current='Bearer renewed';return current;};
 const result=vm.runInContext("fetchAndParse('https://synthetic.invalid/v1.1/animal?contact_id=7&page_size=1')",f.context);
 assert.deepEqual(Array.from(result.items,x=>x.animal.id),['1','2']);assert.equal(f.urls.length,3);
 assert.equal(f.urls[1].url,f.urls[2].url);assert.equal(f.urls[2].authorization,'Bearer renewed');
});
test('animal response without cursor metadata cannot masquerade as complete',()=>{
 const f=animalPagesFixture(()=>({getResponseCode:()=>200,getContentText:()=>'{"items":[],"meta":{}}'}));
 assert.throws(()=>vm.runInContext("fetchAndParse('https://synthetic.invalid/v1.1/animal?id=1')",f.context),/Invalid animal cursor response/);
});
