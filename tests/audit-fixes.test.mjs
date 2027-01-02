// Audit blockers 2.8.6 — fake local accounts only.
import { spawn } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net from "node:net";
import assert from "node:assert";
let n=0; const ok=(c,m)=>{assert(c,m);n++;};
const app=readFileSync("client/src/App.tsx","utf8"), api=readFileSync("api/index.js","utf8");
ok(!api.includes("طريق الدخول القديمة")===false,"legacy login closed message");
ok(api.includes("if (!secret || req.headers.authorization"),"cron fail-closed");
ok(app.includes("reviewedExportText"),"copy/whatsapp review gate");
ok(app.includes("else job.onCancel?.()"),"gate fail-closed");
ok(app.includes('sandbox=""'),"preview iframe sandbox");
ok(app.includes("escAttr(safeFileUrl"),"uploaded iframe attr escaped");
ok(!app.includes('localStorage.setItem("clerk-account-token"'),"token not persisted");
ok(app.includes('useState("صورة وثيقة")'),"upload default category");
ok(JSON.parse(readFileSync("vercel.json","utf8")).headers?.[0]?.headers?.some(h=>h.key==="Content-Security-Policy"),"CSP header");
ok(readFileSync(".gitignore","utf8").includes("*.keystore"),"gitignore keystore");
ok(JSON.parse(readFileSync("package.json","utf8")).version==="2.9.0","version 2.9.0");
const port=await new Promise(r=>{const s=net.createServer();s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>r(p));});});
const dataFile=join(mkdtempSync(join(tmpdir(),"avocat-audit-")),"local.json");
const env={...process.env,PORT:String(port),LOCAL_DATA_FILE:dataFile}; delete env.DATABASE_URL; delete env.CRON_SECRET;
const server=spawn("node",["server.js"],{env,stdio:["ignore","pipe","pipe"]});
let log="";server.stdout.on("data",d=>log+=d);server.stderr.on("data",d=>log+=d);
const base=`http://127.0.0.1:${port}`;
async function call(action,args={},token=""){const r=await fetch(`${base}/api/actions`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,args:{...args,token}})});return{status:r.status,body:await r.json().catch(()=>({}))};}
async function must(a,args,t){const r=await call(a,args,t);assert(r.status===200,`${a} ${r.status} ${JSON.stringify(r.body)} ${log}`);return r.body;}
try{
 for(let i=0;i<50;i++){try{if((await call("getAll")).status===200)break;}catch{} await new Promise(r=>setTimeout(r,200));}
 const owner=(await must("setupFirstAdmin",{name:"مدير وهمي",username:"admin.test",password:"Pass1234",profession:"lawyer"})).token;
 // legacy login 410 + cron fail closed
 ok((await fetch(`${base}/api/login`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username:"admin.test",password:"Pass1234"})})).status===410,"legacy login 410");
 ok((await fetch(`${base}/api/cron/daily-backup`)).status===401,"cron backup no secret 401");
 ok((await fetch(`${base}/api/cron/deadline-alerts`)).status===401,"cron deadlines no secret 401");
 // lawyer office + clerk
 const lawyer=(await must("adminCreateAccount",{name:"محامي وهمي",username:"lawyer.test",password:"Pass1234",profession:"lawyer",role:"member"},owner)).id;
 await must("adminSetAccountStatus",{accountId:lawyer,status:"active"},owner);
 const law=(await must("login",{username:"lawyer.test",password:"Pass1234"})).token;
 const clientA=(await must("saveClient",{id:null,firstName:"موكل",lastName:"أول",cin:"AA1"},law)).id;
 const clientB=(await must("saveClient",{id:null,firstName:"موكل",lastName:"ثاني",cin:"BB2"},law)).id;
 ok((await call("saveClient",{id:null,firstName:"موكل",lastName:"أول"},law)).status===409,"conflict mandatory saveClient");
 const case1=(await must("saveCase",{id:null,clientId:clientA,subject:"مسند",clientRequestId:"case-req-0001"},law)).id;
 const caseDup=(await must("saveCase",{id:null,clientId:clientA,subject:"مسند",clientRequestId:"case-req-0001"},law)).id;
 ok(caseDup===case1,"case idempotent retry");
 const case2=(await call("saveCase",{id:null,clientId:clientB,subject:"سري",opponent:"موكل أول"},law)).status;
 ok(case2===409,"opponent conflict mandatory");
 const caseSecret=(await must("saveCase",{id:null,clientId:clientB,subject:"سري"},law)).id;
 const clerkId=(await must("officeCreateMember",{name:"كاتب وهمي",username:"clerk2.test",password:"Pass1234",teamRole:"clerk"},law)).id;
 const clerk=(await must("login",{username:"clerk2.test",password:"Pass1234"})).token;
 await must("assignCase",{caseId:case1,assignedToId:clerkId},law);
 ok((await call("saveCase",{id:null,clientId:clientB,subject:"تخمين"},clerk)).status===403,"clerk create case unassigned client 403");
 const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.from("x")]).toString("base64");
 ok((await call("uploadClientFile",{clientId:clientB,newCaseSubject:"جديد",mimeType:"image/png",dataBase64:png},clerk)).status===403,"clerk upload unassigned+newcase 403");
 ok((await call("uploadClientFile",{clientId:clientA,caseId:case1,mimeType:"image/png",dataBase64:Buffer.from("notpng").toString("base64")},law)).status===400,"magic bytes mismatch rejected");
 const up1=await must("uploadClientFile",{clientId:clientA,caseId:case1,mimeType:"image/png",dataBase64:png,clientRequestId:"upload-req-01"},law);
 const up2=await must("uploadClientFile",{clientId:clientA,caseId:case1,mimeType:"image/png",dataBase64:png,clientRequestId:"upload-req-01"},law);
 ok(up1.id===up2.id,"upload idempotent");
 ok((await must("getAll",{},law)).files.filter(f=>f.id===up1.id).length===1,"no duplicate file");
 ok((await must("getAll",{},law)).files.find(f=>f.id===up1.id).category==="صورة وثيقة","default category server");
 // member removal scope
 const otherLawyer=(await must("adminCreateAccount",{name:"محامي آخر",username:"lawyer2.test",password:"Pass1234",profession:"lawyer",role:"member"},owner)).id;
 await must("adminSetAccountStatus",{accountId:otherLawyer,status:"active"},owner);
 const law2=(await must("login",{username:"lawyer2.test",password:"Pass1234"})).token;
 ok((await call("officeRemoveMember",{memberId:clerkId},law2)).status===403,"remove other office member 403");
 ok((await call("officeRemoveMember",{memberId:1},law)).status===403,"remove admin/nonmember 403");
 // share token hidden from clerk + expiry
 const share=await must("setCaseShare",{caseId:case1,mode:"create"},law);
 ok(share.expiresAt>Date.now(),"share expiry set");
 ok((await must("getAll",{},clerk)).cases[0].shareToken==="","share token hidden clerk");
 ok((await call("setCaseShare",{caseId:case1,mode:"create"},clerk)).status===403,"clerk share create 403");
 // fees lawyer only + PIN lockout all ops + audit
 await must("feesSetup",{pin:"1234"},law);
 await must("feesSaveEntry",{pin:"1234",caseId:case1,agreed:1000},law);
 const audit1=await must("auditList",{},law);
 ok(audit1.audit.some(a=>a.entity==="أتعاب"),"fee change audited");
 for(let i=0;i<5;i++) await call("feesAddPayment",{pin:"9999",caseId:case1,date:"2027-01-01",amount:10},law);
 ok((await call("feesUnlock",{pin:"1234"},law)).status===429,"fees PIN lockout across ops");
 // clerk-owner profession: create clerk account own office, fees forbidden
 const clerkOwner=(await must("adminCreateAccount",{name:"كاتب مالك",username:"clerkowner.test",password:"Pass1234",profession:"clerk",role:"member"},owner)).id;
 await must("adminSetAccountStatus",{accountId:clerkOwner,status:"active"},owner);
 const co=(await must("login",{username:"clerkowner.test",password:"Pass1234"})).token;
 ok((await call("feesSetup",{pin:"1234"},co)).status===403,"clerk-owner fees 403");
 // push SSRF + ownership
 ok((await call("pushSubscribe",{provider:"webpush",endpoint:"https://127.0.0.1/push",keys:{p256dh:"x",auth:"y"}},law)).status===400,"push SSRF blocked");
 await must("pushSubscribe",{provider:"webpush",endpoint:"https://fcm.googleapis.com/fcm/send/abc",keys:{p256dh:"x",auth:"y"}},law);
 ok((await call("pushSubscribe",{provider:"webpush",endpoint:"https://fcm.googleapis.com/fcm/send/abc",keys:{p256dh:"x",auth:"y"}},law2)).status===403,"push endpoint steal 403");
 // date validation
 ok((await call("saveTask",{id:null,title:"x",date:"2027-02-31"},law)).status===400,"invalid calendar date");
 // activation code single-use race (sequential second use)
 const oldCode=(await must("adminCreateEntryCode",{},owner)).code;
 const issued=await must("adminCreateEntryCode",{},owner);
 ok(issued.expiresAt>Date.now()+14*60*1000 && issued.expiresAt<=Date.now()+15*60*1000+5000,"entry code valid 15 minutes");
 ok((await call("register",{name:"قديم وهمي",username:"oldcode.test",password:"Pass1234",profession:"clerk",inviteCode:oldCode})).status!==200,"new entry code cancels old");
 const code=issued.code;
 const regs=await Promise.all([call("register",{name:"واحد وهمي",username:"race1.test",password:"Pass1234",profession:"clerk",inviteCode:code}),
   call("register",{name:"جوج وهمي",username:"race2.test",password:"Pass1234",profession:"clerk",inviteCode:code})]);
 ok(regs.filter(r=>r.status===200).length===1,"activation code single use race");
 // subscription expiry incl team, data kept
 await must("adminSetPaidUntil",{accountId:lawyer,paidUntil:Date.now()-1000},owner);
 const expired=await must("getAll",{},law);
 ok(expired.subscriptionExpired && expired.cases.length===0,"expired lawyer locked getAll");
 ok((await call("saveClient",{id:null,firstName:"x",lastName:"y"},law)).status===403,"expired lawyer action 403");
 ok((await call("getAll",{},clerk)).body.subscriptionExpired,"expired team locked");
 await must("adminSetPaidUntil",{accountId:lawyer,paidUntil:Date.now()+86400000},owner);
 ok((await must("getAll",{},law)).cases.length>=2,"data kept after renewal");
 // TOTP disable requires code + rate limit (setup/confirm via secret: compute in test using crypto)
 const setup=await must("totpSetup",{password:"Pass1234"},law2);
 ok(!!setup.secret,"totp setup");
 ok((await call("totpDisable",{password:"Pass1234",code:"000000"},law2)).status===400,"totp disable when not enabled rejected");
 for(let i=0;i<5;i++) await call("totpConfirm",{code:"000000"},law2);
 ok((await call("totpConfirm",{code:"000000"},law2)).status===429,"totp guessing lockout");
 // concurrent workspace saves no lost update (parallel tasks)
 const before=(await must("getAll",{},law)).tasks.length;
 await Promise.all(Array.from({length:8},(_,i)=>must("saveTask",{id:null,title:`مهمة ${i}`,date:"2027-03-01"},law)));
 const after=(await must("getAll",{},law)).tasks.length;
 ok(after===before+8,`optimistic locking parallel saves ${before}->${after}`);
 console.log(`audit-fixes tests: ${n}/${n} passed`);
} finally { server.kill(); }
