const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const client=fs.readFileSync(require('node:path').join(__dirname,'../supabase-client.js'),'utf8');
const application=fs.readFileSync(require('node:path').join(__dirname,'../app.js'),'utf8');
function api(mock){
 const scope={sbReq:mock,console};
 vm.createContext(scope);
 vm.runInContext(client.slice(client.indexOf('const ScheduleAPI ='),client.indexOf('// ---- MEMBERSHIP ENGINE V2 ----'))+';globalThis.schedule=ScheduleAPI;',scope);
 vm.runInContext(client.slice(client.indexOf('const CheckinAPI ='),client.indexOf('  // Check-in manual para gente nueva/sin perfil')>=0?client.indexOf('  // Check-in manual para gente nueva/sin perfil'):client.indexOf('// Check-in manual para gente nueva/sin perfil'))+'};globalThis.checkin=CheckinAPI;',scope);
 return scope;
}
const missing=()=>Object.assign(new Error('missing RPC'),{code:'PGRST202'});
const old={id:'old',day_of_week:2,valid_from:'-infinity',valid_until:'2026-12-21'};
const current={id:'new',day_of_week:2,valid_from:'2026-12-21',valid_until:null};
test('Vigencia inclusiva desde, exclusiva hasta; fechas históricas intactas',()=>{
 const {schedule}=api(()=>{});
 assert.equal(schedule.forDate([old,current],'2026-12-15')[0].id,'old');
 assert.equal(schedule.forDate([old,current],'2026-12-22')[0].id,'new');
 assert.equal(schedule.forDate([old,current],'2026-12-23').length,0);
 assert.equal(schedule.isActive({id:'legacy'},'2026-12-22'),true);
});
test('V2: catálogo solo recurre a clases regulares cuando RPC no existe',async()=>{
 const calls=[];
 const {schedule}=api(async(method,path,body)=>{calls.push([path,body]);if(path==='rpc/current_organization_id')return 'org-id';if(path==='rpc/activity_day_v3')throw missing();return [old,current];});
 const result=await schedule.getActivityDay('2026-12-22');
 assert.equal(result.v3,false);assert.equal(result.activities.length,1);assert.equal(result.activities[0].id,'new');assert.equal(result.activities[0].kind,'regular');
 assert.match(calls[2][0],/organization_id=eq.org-id/);
});
test('V3: conserva los IDs de plantillas reservables y de sesión',async()=>{
 const row={id:'template',booking_session_id:'session',kind:'booking',class_type:'strength'};
 const {schedule}=api(async(method,path)=>path==='rpc/current_organization_id'?'org':[row]);
 const result=await schedule.getActivityDay('2026-12-22');
 assert.equal(result.v3,true);assert.equal(result.activities[0].id,'template');assert.equal(result.activities[0].booking_session_id,'session');
});
test('Asignación reservable y actividad adicional usan RPC atómico; no insertan reservas directamente',async()=>{
 const calls=[];const {checkin}=api(async(method,path,body)=>{calls.push({path,body});return 'checkin';});
 await checkin.recordActivity('arrival',{id:'template',kind:'booking'},true);
 assert.equal(calls.length,1);assert.equal(calls[0].path,'rpc/activity_record_attendance_v3');
 assert.equal(calls[0].body.p_kind,'booking');assert.equal(calls[0].body.p_schedule,'template');assert.equal(calls[0].body.p_additional,true);
});
test('V2: asignación regular puede usar RPC anterior; reserva nunca se degrada a clase normal',async()=>{
 const calls=[];const {checkin}=api(async(method,path,body)=>{calls.push({path,body});if(path.includes('_v3'))throw missing();return 'ok';});
 await checkin.recordActivity('arrival',{kind:'regular',id:'old'},false);
 assert.equal(calls[1].path,'rpc/attendance_record_class');
 assert.equal(calls[1].body.p_additional,false);
 await assert.rejects(checkin.recordActivity('arrival',{kind:'booking',id:'template'},true),/missing RPC/);
 assert.equal(calls.length,3);
});
test('Cupo, permisos y errores de red no ejecutan una segunda mutación',async()=>{
 for(const code of ['P0001','42501',undefined]){
  let n=0;const err=Object.assign(new Error('Error de prueba'),{code});
  const {checkin}=api(async()=>{n++;throw err;});
  await assert.rejects(checkin.recordActivity('arrival',{kind:'regular',id:'class'},true),/Error de prueba/);
  assert.equal(n,1);
 }
});
test('El catálogo falla explícitamente si hay error de permisos o red',async()=>{
 let n=0;const {schedule}=api(async(method,path)=>{n++;if(path.includes('current_organization'))return 'org';throw Object.assign(new Error('denied'),{code:'42501'});});
 await assert.rejects(schedule.getActivityDay('2026-12-22'),/denied/);assert.equal(n,2);
});
test('Agrupación: una reserva apunta a la sesión, no al ID de plantilla; no duplica la clase regular asociada',()=>{
 const {schedule}=api(()=>{});
 const regular={id:'strength-class',day_of_week:2,class_type:'strength',start_time:'07:00:00',end_time:'07:40:00'};
 const activity={id:'template',kind:'booking',class_type:'strength',start_time:'07:00:00',end_time:'07:40:00',booking_session_id:'session'};
 const row={id:'checkin',user_id:'member',booking_session_id:'session',assigned_class_id:'strength-class'};
 const context={ScheduleAPI:schedule,allSchedule:[regular],date:'2026-12-22',catalog:{activities:[activity]},rows:[row],timeToMinutes:t=>Number(t.split(':')[0])*60+Number(t.split(':')[1])};
 context.CLASS_TYPE_INFO={};vm.createContext(context);
 vm.runInContext(application.slice(application.indexOf('    const regularRows = ScheduleAPI.forDate('),application.indexOf('    // KPIs de calidad de lista.'))+';globalThis.day=dayClasses;globalThis.matches=matchesActivity;globalThis.already=alreadyAssigned;',context);
 assert.equal(context.day.length,1);assert.equal(context.day[0].rosterId,'strength-class');assert.equal(context.matches(row,context.day[0]),true);assert.equal(context.already(row,context.day[0]),true);
 assert.equal(context.matches({...row,booking_session_id:'another'},context.day[0]),false);
 assert.equal(context.matches({...row,booking_session_id:null},context.day[0]),true);
});
