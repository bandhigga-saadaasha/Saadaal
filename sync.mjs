import {initializeApp,cert} from 'firebase-admin/app';
import {getFirestore,Timestamp} from 'firebase-admin/firestore';
import {getMessaging} from 'firebase-admin/messaging';

initializeApp({credential:cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT))});
const db=getFirestore();

const TZ=3*3600e3;   // waqtiga GMT+3
const day=864e5;
// Horyaalada iyo Champions League: ciyaar kasta oo ay ku jirto koox ka mid ah liiska waa soo gelaysaa
const LEAGUES={
 'eng.1':{name:'Premier League',must:['arsenal','manchester city','manchester united','liverpool','chelsea','brighton','tottenham']},
 'ita.1':{name:'Serie A',must:['milan','juventus','inter','roma','napoli','como','lazio','atalanta']},
 'esp.1':{name:'La Liga',must:['real madrid','barcelona','atletico madrid','real betis']},
 'uefa.champions':{name:'Champions League',must:['paris saint germain','real madrid','arsenal','liverpool','manchester city','bayern','manchester united','como','inter','atletico madrid']}
};
// GW lambarka: Sabtida 21 Nov 2026 (00:00 GMT+3) = GW12
const GW_ANCHOR=Date.UTC(2026,10,21)-TZ, GW_START=12;
const FIX={'Internazionale':'Inter Milan','Bayern München':'Bayern Munich','AS Roma':'Roma'};
const norm=s=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/-/g,' ');
const fix=n=>FIX[n]||n;
const ymd=t=>new Date(t).toISOString().slice(0,10).replace(/-/g,'');

async function getEvents(slug,dates){
  const url=`https://site.api.espn.com/apis/site/v2/sports/soccer/${slug}/scoreboard?dates=${dates}`;
  const r=await fetch(url,{headers:{'user-agent':'Mozilla/5.0','accept':'application/json'}});
  if(!r.ok){const t=(await r.text()).slice(0,150);throw new Error('HTTP '+r.status+' '+dates+' '+t)}
  return (await r.json()).events||[];
}
function parse(e){
  const c=e.competitions?.[0];if(!c)return null;
  const h=c.competitors.find(x=>x.homeAway==='home'),a=c.competitors.find(x=>x.homeAway==='away');
  if(!h||!a)return null;
  return {id:String(e.id),home:fix(h.team.displayName),away:fix(a.team.displayName),
    homeCrest:h.team.logo||'',awayCrest:a.team.logo||'',hc:h.team.abbreviation||'',ac:a.team.abbreviation||'',
    ms:new Date(e.date).getTime(),done:e.status?.type?.completed===true,hs:parseInt(h.score),as:parseInt(a.score)};
}
// 00:00 GMT+3 ee maalinta dowFrom ugu dambeysay
function lastDay(dow){
  const loc=new Date(Date.now()+TZ),back=(loc.getUTCDay()-dow+7)%7;
  return Date.UTC(loc.getUTCFullYear(),loc.getUTCMonth(),loc.getUTCDate()-back)-TZ;
}
// Saddex daaqadood: Sabti->Talaado, Talaado->Jimce, Jimce->Sabti (waqtiga GMT+3)
const dow=new Date(Date.now()+TZ).getUTCDay();
const wStart=lastDay(6);                       // Sabtidii ugu dambeysay = bilowga todobaadka
let start,end;
if(dow===6||dow===0||dow===1){start=wStart;end=start+3*day}
else if(dow>=2&&dow<=4){start=lastDay(2);end=start+3*day}
else{start=lastDay(5);end=start+day}
const week='GW'+(GW_START+Math.round((wStart-GW_ANCHOR)/(7*day)));
console.log('daaqad:',week,new Date(start).toISOString(),'->',new Date(end).toISOString());

const known=new Map();let errs=0,okAny=0;const cand=new Map();
for(const [slug,L] of Object.entries(LEAGUES)){
  let n=0,ok=0;
  for(let t=start-2*day;t<=end;t+=day){
    try{
      const ev=await getEvents(slug,ymd(t));ok++;
      for(const e of ev){
        const f=parse(e);if(!f)continue;
        f.league=L.name;known.set(f.id,f);n++;
        const must=L.must.some(m=>norm(f.home).includes(m)||norm(f.away).includes(m));
        if(f.ms>=start&&f.ms<end&&must)cand.set(f.id,f);
      }
    }catch(err){errs++;console.log(L.name,ymd(t),err.message)}
  }
  if(ok)okAny++;
  console.log(L.name,'events:',n,'maalmo:',ok);
}
if(!okAny)throw new Error('Ma jiro horyaal la soo qaadi karay');

const ex=new Set((await db.collection('fixtures').where('week','==',week).get()).docs.map(d=>d.id));
for(const c of cand.values()){
  const base={home:c.home,away:c.away,homeCrest:c.homeCrest,awayCrest:c.awayCrest,hc:c.hc,ac:c.ac,
    league:c.league,kickoff:Timestamp.fromMillis(c.ms),week};
  if(!ex.has(c.id))Object.assign(base,{done:false,hs:null,as:null});
  await db.doc('fixtures/'+c.id).set(base,{merge:true});
}
console.log(week,'- ciyaaro la kaydiyay:',cand.size);

// Digniin (notification) marka ciyaaro cusub la soo geliyo
const fresh=[...cand.values()].filter(c=>!ex.has(c.id));
if(fresh.length){
  const toks=(await db.collection('tokens').get()).docs.map(d=>d.id);
  if(toks.length){
    const m=getMessaging();let sent=0;
    for(let i=0;i<toks.length;i+=500){
      const part=toks.slice(i,i+500);
      const r=await m.sendEachForMulticast({tokens:part,
        notification:{title:'🟢 Prediction time now',body:fresh.length+' new match'+(fresh.length>1?'es':'')+' added. Make your predictions!'},
        webpush:{fcmOptions:{link:'https://bandhigga-saadaasha.github.io/Saadaal/'}}});
      sent+=r.successCount;
      for(let j=0;j<r.responses.length;j++){const x=r.responses[j];
        if(!x.success&&/not-registered|invalid-registration/.test((x.error&&x.error.code)||''))await db.doc('tokens/'+part[j]).delete()}
    }
    console.log('notifications la diray:',sent);
  }
}

// Nadiifi ciyaaraha mustaqbalka ee aan ku jirin daaqadda hadda (habab hore)
for(const d of (await db.collection('fixtures').where('done','==',false).get()).docs){
  const x=d.data(),k=x.kickoff.toMillis();
  if(k>Date.now()&&(k>=end||k<start)&&!cand.has(d.id)){await d.ref.delete();console.log('la tirtiray:',d.id)}
}

// Natiijooyinka
const open=(await db.collection('fixtures').where('done','==',false).get()).docs;
let fin=0;
for(const d of open){
  const f=known.get(d.id);
  if(f&&f.done&&Number.isFinite(f.hs)&&Number.isFinite(f.as)){await d.ref.update({done:true,hs:f.hs,as:f.as});fin++}
}
console.log('natiijooyin la dhammeeyay:',fin);

// Liiska VIP (magacyo + sawirro)
const names=[],photos={};
(await db.collection('vip').get()).docs.forEach(d=>{const x=d.data();if(x.name){names.push(x.name);if(x.photo)photos[x.name]=x.photo}});
await db.doc('meta/vip').set({names,photos,updated:Timestamp.now()});
console.log('VIP:',names.length);
