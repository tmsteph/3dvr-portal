import {candidate,makeRecord,addRecord,exportPrivate} from './history-model.js';
const $ = id => document.getElementById(id);
let records = [];
const fields=['date','event','role','company','hours','status','source'];
const message = t => { $('feedback').textContent=t; };
$('sample').addEventListener('click',()=>{ $('raw').value='Date: 2026-12-10\nEvent: Fictional conference\nRole: A1\nCompany: Example Production\nHours: 8'; });
$('clear').addEventListener('click',()=>{$('raw').value='';});
$('extract').addEventListener('click',()=>{const c=candidate($('raw').value);for(const key of fields) if(key in c) $(key).value=c[key];message('Review each suggested field and choose the correct status.');});
function render(){
 $('records').replaceChildren();
 for(const [index,r] of records.entries()){
   const li=document.createElement('li'), text=document.createElement('span'), button=document.createElement('button');
   text.textContent=[r.date,r.role,r.event,r.status,r.hours===null?'':r.hours+' h'].filter(Boolean).join(' · ')+' ';
   button.type='button';button.textContent='Remove';button.setAttribute('aria-label','Remove record '+(index+1));
   button.addEventListener('click',()=>{records=records.filter((_,i)=>i!==index);render();});
   li.append(text,button);$('records').append(li);
 }
 const worked=records.filter(r=>r.status==='worked'), confirmed=records.filter(r=>r.status==='confirmed');
 $('summary').textContent=records.length+' private records · '+worked.length+' worked · '+confirmed.length+' confirmed upcoming/assigned (check dates yourself)';
 $('download').disabled=records.length===0;
}
$('review').addEventListener('submit',event=>{
 event.preventDefault();
 try{const record=makeRecord(Object.fromEntries(fields.map(k=>[k,$(k).value])));records=addRecord(records,record);$('review').reset();$('raw').value='';render();message('Private record added. Download your records before closing this page.');}catch(e){message(e.message);}
});
$('download').addEventListener('click',()=>{
 const url=URL.createObjectURL(new Blob([exportPrivate(records)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='crew-work-history-private.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
});render();
