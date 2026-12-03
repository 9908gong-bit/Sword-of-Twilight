/* 황혼의 검 서버 v1.0.0
 * - public/index.html 게임 파일을 그대로 보여줌
 * - 계정(아이디·닉네임·비밀번호), 저장 데이터, 우편함, GM 우편 API
 * - DATABASE_URL(Neon Postgres)이 있으면 DB에, 없으면 메모리에 저장(테스트용, 재시작하면 사라짐)
 * 환경 변수: DATABASE_URL, GM_ID, GM_PW, GM_NICK, BETA_PW, PORT
 */
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const PORT=process.env.PORT||3000;
const GM_ID=process.env.GM_ID||'GM',GM_PW=process.env.GM_PW||'',GM_NICK=process.env.GM_NICK||'GM';
const BETA_ID='베타',BETA_PW=process.env.BETA_PW||'베타',BETA_NICK='베타';
const NFC=s=>String(s||'').normalize('NFC').trim();
const len=s=>[...s].length;

/* ---------- 비밀번호 해시 (scrypt) ---------- */
function hashPw(pw){const salt=crypto.randomBytes(16).toString('hex');return salt+':'+crypto.scryptSync(pw,salt,32).toString('hex')}
function checkPw(pw,h){const[salt,k]=String(h).split(':');if(!salt||!k)return false;const a=crypto.scryptSync(pw,salt,32),b=Buffer.from(k,'hex');return b.length==a.length&&crypto.timingSafeEqual(a,b)}

/* ---------- 저장소: Postgres 또는 메모리 ---------- */
let DB;
async function initDB(){
  if(process.env.DATABASE_URL){
    const{Pool}=require('pg');const pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:false}});const q=(s,p)=>pool.query(s,p);
    await q(`create table if not exists tw_users(id text primary key,nick text unique not null,pw text not null,gm boolean default false,beta boolean default false,data jsonb default '{}'::jsonb,created timestamptz default now())`);
    await q(`create table if not exists tw_sessions(token text primary key,uid text not null,created timestamptz default now())`);
    await q(`create table if not exists tw_mail(id bigserial primary key,uid text not null,sender text,title text,body text,gem int default 0,weap text,got boolean default false,del boolean default false,created timestamptz default now())`);
    await q(`create index if not exists tw_mail_uid on tw_mail(uid)`);
    DB={
      user:async id=>(await q('select * from tw_users where id=$1',[id])).rows[0],
      byNick:async n=>(await q('select * from tw_users where nick=$1',[n])).rows[0],
      create:async u=>{await q('insert into tw_users(id,nick,pw,gm,beta,data) values($1,$2,$3,$4,$5,$6)',[u.id,u.nick,u.pw,!!u.gm,!!u.beta,u.data||{}])},
      setPw:async(id,pw,gm)=>{await q('update tw_users set pw=$2,gm=$3 where id=$1',[id,pw,!!gm])},
      setData:async(id,d)=>{await q('update tw_users set data=$2 where id=$1',[id,d])},
      ids:async()=>(await q('select id from tw_users')).rows.map(r=>r.id),
      sess:async t=>(await q('select uid from tw_sessions where token=$1',[t])).rows[0],
      newSess:async(t,uid)=>{await q('insert into tw_sessions(token,uid) values($1,$2)',[t,uid])},
      endSess:async t=>{await q('delete from tw_sessions where token=$1',[t])},
      mails:async uid=>(await q('select * from tw_mail where uid=$1 and not del order by id desc limit 100',[uid])).rows,
      addMail:async(uid,m)=>{await q('insert into tw_mail(uid,sender,title,body,gem,weap) values($1,$2,$3,$4,$5,$6)',[uid,m.from,m.title,m.body,m.gem,m.weap])},
      mailGot:async(uid,id)=>(await q('update tw_mail set got=true where uid=$1 and id=$2 and not got and not del returning *',[uid,id])).rows[0],
      mailDel:async(uid,id)=>{await q('update tw_mail set del=true where uid=$1 and id=$2',[uid,id])}};
    console.log('DB: Postgres');
  }else{
    const U=new Map(),S=new Map(),M=[];let mid=1;
    DB={user:async id=>U.get(id),byNick:async n=>[...U.values()].find(u=>u.nick==n),create:async u=>{U.set(u.id,{data:{},...u})},setPw:async(id,pw,gm)=>{const u=U.get(id);u.pw=pw;u.gm=gm},
      setData:async(id,d)=>{U.get(id).data=d},ids:async()=>[...U.keys()],sess:async t=>S.has(t)?{uid:S.get(t)}:null,newSess:async(t,uid)=>{S.set(t,uid)},endSess:async t=>{S.delete(t)},
      mails:async uid=>M.filter(m=>m.uid==uid&&!m.del).sort((a,b)=>b.id-a.id),addMail:async(uid,m)=>{M.push({id:mid++,uid,sender:m.from,title:m.title,body:m.body,gem:m.gem,weap:m.weap,got:false,del:false,created:new Date()})},
      mailGot:async(uid,id)=>{const m=M.find(m=>m.uid==uid&&m.id==id&&!m.got&&!m.del);if(m)m.got=true;return m},mailDel:async(uid,id)=>{const m=M.find(m=>m.uid==uid&&m.id==id);if(m)m.del=true}};
    console.log('DB: 메모리 (DATABASE_URL 없음 — 재시작하면 데이터가 사라져요)');
  }
  /* 기본 계정: GM·베타 */
  const gm=await DB.user(GM_ID);
  if(!gm){if(GM_PW){await DB.create({id:GM_ID,nick:GM_NICK,pw:hashPw(GM_PW),gm:true});console.log('GM 계정 생성:',GM_ID)}else console.log('GM_PW가 없어서 GM 계정을 만들지 않았어요')}
  else if(GM_PW&&!checkPw(GM_PW,gm.pw))await DB.setPw(GM_ID,hashPw(GM_PW),true);
  if(!await DB.user(BETA_ID))await DB.create({id:BETA_ID,nick:BETA_NICK,pw:hashPw(BETA_PW),beta:true});
}
const WELCOME={from:'모험가 길드',title:'우편함이 열렸어요',body:'운영자가 보내는 보상과 소식이 여기로 와요.',gem:0,weap:null};
const pubUser=u=>({id:u.id,nick:u.nick,gm:!!u.gm,beta:!!u.beta,data:u.data||{}});
const pubMail=m=>({id:String(m.id),from:m.sender,title:m.title,body:m.body,gem:m.gem||0,weap:m.weap||null,got:!!m.got,t:new Date(m.created).getTime()});

/* ---------- 요청 처리 ---------- */
function send(res,code,obj){const b=JSON.stringify(obj);res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(b)}
function body(req){return new Promise(r=>{let s='';req.on('data',c=>{s+=c;if(s.length>2e6)req.destroy()});req.on('end',()=>{try{r(JSON.parse(s||'{}'))}catch(e){r({})}})})}
async function auth(req){const t=(req.headers.authorization||'').replace('Bearer ','');if(!t)return null;const s=await DB.sess(t);if(!s)return null;const u=await DB.user(s.uid);return u?{u,t}:null}
const tries=new Map();function limited(ip){const n=Date.now(),a=(tries.get(ip)||[]).filter(x=>n-x<60000);a.push(n);tries.set(ip,a);return a.length>20}

const API={
  'GET /api/ping':async()=>({ok:1,v:'1.0.0'}),
  'POST /api/signup':async(b,req)=>{if(limited(req.socket.remoteAddress))return[429,{err:'잠시 후 다시 시도해 주세요.'}];
    const id=NFC(b.id),nick=NFC(b.nick),pw=String(b.pw||'');
    if(len(id)<4)return[400,{err:'아이디는 4자 이상이어야 해요.'}];if(len(pw)<4)return[400,{err:'비밀번호는 4자 이상이어야 해요.'}];if(!nick)return[400,{err:'닉네임을 적어 주세요.'}];
    if(len(id)>64||len(nick)>24||len(pw)>200)return[400,{err:'너무 길어요.'}];
    if(await DB.user(id))return[409,{err:'이미 있는 아이디예요.'}];if(await DB.byNick(nick))return[409,{err:'이미 있는 닉네임이에요.'}];
    await DB.create({id,nick,pw:hashPw(pw)});await DB.addMail(id,WELCOME);const t=crypto.randomBytes(24).toString('hex');await DB.newSess(t,id);
    return{token:t,user:pubUser(await DB.user(id))}},
  'POST /api/login':async(b,req)=>{if(limited(req.socket.remoteAddress))return[429,{err:'잠시 후 다시 시도해 주세요.'}];
    const u=await DB.user(NFC(b.id));if(!u||!checkPw(String(b.pw||''),u.pw))return[401,{err:'아이디 또는 비밀번호가 틀렸어요.'}];
    const t=crypto.randomBytes(24).toString('hex');await DB.newSess(t,u.id);return{token:t,user:pubUser(u)}},
  'GET /api/me':async(b,req,a)=>a?{user:pubUser(a.u)}:[401,{err:'로그인이 필요해요.'}],
  'POST /api/logout':async(b,req,a)=>{if(a)await DB.endSess(a.t);return{ok:1}},
  'POST /api/save':async(b,req,a)=>{if(!a)return[401,{err:'로그인이 필요해요.'}];const d=b.data&&typeof b.data=='object'?b.data:{};delete d.mail;await DB.setData(a.u.id,d);return{ok:1}},
  'GET /api/mail':async(b,req,a)=>a?{mail:(await DB.mails(a.u.id)).map(pubMail)}:[401,{err:'로그인이 필요해요.'}],
  'POST /api/mail/got':async(b,req,a)=>{if(!a)return[401,{err:'로그인이 필요해요.'}];const m=await DB.mailGot(a.u.id,+b.id);return m?{mail:pubMail(m)}:[409,{err:'이미 받았어요.'}]},
  'POST /api/mail/del':async(b,req,a)=>{if(!a)return[401,{err:'로그인이 필요해요.'}];await DB.mailDel(a.u.id,+b.id);return{ok:1}},
  'POST /api/gm/mail':async(b,req,a)=>{if(!a||!a.u.gm)return[403,{err:'GM만 쓸 수 있어요.'}];
    const m={from:NFC(b.from)||'GM',title:NFC(b.title)||'선물',body:String(b.body||'').slice(0,500),gem:Math.max(0,Math.min(1e9,parseInt(b.gem)||0)),weap:b.weap?String(b.weap).slice(0,40):null};
    const to=NFC(b.to);if(!to){const ids=await DB.ids();for(const id of ids)await DB.addMail(id,m);return{n:ids.length}}
    const u=await DB.byNick(to)||await DB.user(to);if(!u)return[404,{err:'그런 닉네임이 없어요'}];await DB.addMail(u.id,m);return{n:1}}};

const server=http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://x'),key=req.method+' '+url.pathname;
    if(API[key]){const b=req.method=='POST'?await body(req):{},a=await auth(req);let r=await API[key](b,req,a);if(Array.isArray(r))return send(res,r[0],r[1]);return send(res,200,r)}
    if(url.pathname.startsWith('/api/'))return send(res,404,{err:'없는 주소예요.'});
    const pf=path.join(__dirname,'public','index.html'),f=fs.existsSync(pf)?pf:path.join(__dirname,'index.html');fs.readFile(f,(e,d)=>{if(e){res.writeHead(500);return res.end('index.html 없음')}res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-cache'});res.end(d)});
  }catch(e){console.error(e);send(res,500,{err:'서버 오류가 났어요.'})}
});

/* ---------- 실시간 파티 (WebSocket, 외부 패키지 없이 직접 구현) ----------
 * 방장(host)이 게임을 계산하고, 파티원(guest)은 입력만 보내고 화면은 방장이 보낸 상태로 그림.
 * 서버는 방(6자리 비밀번호)마다 메시지를 중계만 함. */
const rooms=new Map();let cid=1;
function wsSend(c,obj){if(c.dead)return;const p=Buffer.from(typeof obj=='string'?obj:JSON.stringify(obj));let h;
  if(p.length<126)h=Buffer.from([0x81,p.length]);else if(p.length<65536){h=Buffer.alloc(4);h[0]=0x81;h[1]=126;h.writeUInt16BE(p.length,2)}else{h=Buffer.alloc(10);h[0]=0x81;h[1]=127;h.writeBigUInt64BE(BigInt(p.length),2)}
  try{c.sock.write(Buffer.concat([h,p]))}catch(e){}}
function wsClose(c){if(c.dead)return;c.dead=true;try{c.sock.end(Buffer.from([0x88,0]))}catch(e){}leaveRoom(c)}
function leaveRoom(c){const r=c.room&&rooms.get(c.room);if(!r)return;c.room=null;
  if(r.host===c){for(const g of r.guests)wsSend(g,{t:'closed'}),g.room=null;rooms.delete(r.code)}
  else{r.guests=r.guests.filter(g=>g!==c);wsSend(r.host,{t:'left',id:c.id})}}
function onMsg(c,m){
  if(m.t=='host'){leaveRoom(c);const code=String(m.code||'');if(!/^\d{6}$/.test(code))return wsSend(c,{t:'err',err:'비밀번호는 숫자 6자리예요.'});
    if(rooms.has(code))return wsSend(c,{t:'err',err:'이미 있는 방이에요. 다시 만들어 주세요.'});rooms.set(code,{code,host:c,guests:[]});c.room=code;return wsSend(c,{t:'hosted',code})}
  if(m.t=='join'){leaveRoom(c);const r=rooms.get(String(m.code||''));if(!r)return wsSend(c,{t:'err',err:'방을 찾을 수 없어요.'});
    if(r.guests.length>=2)return wsSend(c,{t:'err',err:'방이 가득 찼어요.'});if(r.started)return wsSend(c,{t:'err',err:'이미 던전에 출발한 방이에요.'});
    r.guests.push(c);c.room=r.code;c.info={name:String(m.name||'모험가').slice(0,24),wid:String(m.wid||'old').slice(0,30),ch:String(m.ch||'hero').slice(0,30)};
    wsSend(c,{t:'joined',code:r.code,id:c.id});return wsSend(r.host,{t:'peer',id:c.id,...c.info})}
  if(m.t=='leave')return leaveRoom(c);
  const r=c.room&&rooms.get(c.room);if(!r)return;
  if(r.host===c){if(m.t=='start')r.started=true;if(m.t=='lobbyback')r.started=false;
    if(m.t=='kick'){const g=r.guests.find(g=>g.id==m.id);if(g){wsSend(g,{t:'kicked'});r.guests=r.guests.filter(x=>x!==g);g.room=null}return}
    const raw=JSON.stringify(m);for(const g of r.guests)if(m.to==null||m.to==g.id)wsSend(g,raw);return}
  m.from=c.id;wsSend(r.host,m)}
/* 상태(snap)는 해석하지 않고 그대로 전달. 느린 파티원에게는 밀린 만큼 건너뜀(쌓이면 렉이 계속 늘어남) */
function relaySnap(c,txt){const r=c.room&&rooms.get(c.room);if(!r||r.host!==c)return;for(const g of r.guests){if(g.sock.writableLength>24000)continue;wsSend(g,txt)}}
server.on('upgrade',(req,sock)=>{
  if(!req.url.startsWith('/ws')){sock.destroy();return}
  const key=req.headers['sec-websocket-key'];if(!key){sock.destroy();return}
  const acc=crypto.createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+acc+'\r\n\r\n');
  sock.setNoDelay(true);const c={id:cid++,sock,buf:Buffer.alloc(0),frag:[]};
  const ka=setInterval(()=>{try{sock.write(Buffer.from([0x89,0]))}catch(e){}},25000);
  sock.on('data',d=>{c.buf=Buffer.concat([c.buf,d]);
    while(c.buf.length>=2){const b0=c.buf[0],b1=c.buf[1],op=b0&15,fin=b0&128;let len=b1&127,off=2;
      if(len==126){if(c.buf.length<4)return;len=c.buf.readUInt16BE(2);off=4}else if(len==127){if(c.buf.length<10)return;len=Number(c.buf.readBigUInt64BE(2));off=10}
      if(len>4e6)return wsClose(c);const mk=b1&128;if(c.buf.length<off+(mk?4:0)+len)return;
      let pay=c.buf.subarray(off+(mk?4:0),off+(mk?4:0)+len);if(mk){const k=c.buf.subarray(off,off+4);pay=Buffer.from(pay);for(let i=0;i<pay.length;i++)pay[i]^=k[i&3]}
      c.buf=c.buf.subarray(off+(mk?4:0)+len);
      if(op==8)return wsClose(c);if(op==9){try{sock.write(Buffer.concat([Buffer.from([0x8a,pay.length]),pay]))}catch(e){}continue}if(op==10)continue;
      if(op==1||op==0){c.frag.push(pay);if(!fin)continue;const txt=Buffer.concat(c.frag).toString('utf8');c.frag=[];if(txt.startsWith('{"t":"snap"')){relaySnap(c,txt);continue}let m;try{m=JSON.parse(txt)}catch(e){continue}onMsg(c,m)}}});
  const bye=()=>{clearInterval(ka);if(!c.dead){c.dead=true;leaveRoom(c)}};sock.on('close',bye);sock.on('error',bye);
});
initDB().then(()=>server.listen(PORT,()=>console.log('황혼의 검 서버 실행 중: '+PORT))).catch(e=>{console.error('DB 연결 실패',e);process.exit(1)});
