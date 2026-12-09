import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS','Content-Type':'application/json'}
const reply=(message: string,status=400)=>new Response(JSON.stringify({message}),{status,headers})
Deno.serve(async req=>{
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers})
 if(req.method!=='POST')return reply('Método no permitido',405)
 try{
 const authorization=req.headers.get('Authorization')
 if(!authorization)return reply('Unauthorized',401)
 const url=Deno.env.get('SUPABASE_URL')!
 const user=createClient(url,Deno.env.get('SUPABASE_ANON_KEY')!,{global:{headers:{Authorization:authorization}},auth:{persistSession:false}})
 const {data:{user:caller},error:authError}=await user.auth.getUser()
 if(authError||!caller)return reply('Unauthorized',401)
 const {data:org,error:orgError}=await user.rpc('current_organization_id')
 if(orgError||!org)return reply('Organización no disponible',403)
 const admin=createClient(url,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false}})
 const {data:membership,error:roleError}=await admin.from('organization_members').select('role').eq('organization_id',org).eq('user_id',caller.id).eq('is_active',true).single()
 if(roleError||membership?.role!=='master_admin')return reply('Solo Admin Maestro',403)
 const {user_id,email}=await req.json()
 if(typeof user_id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user_id)||typeof email!=='string')return reply('Datos inválidos')
 const normalized=email.trim().toLowerCase()
 if(normalized.length>254||!/^\S+@[^\s@]+\.[^\s@]+$/.test(normalized)||normalized.split('@').length!==2)return reply('Correo inválido')
 const {data:members,error:targetError}=await admin.from('organization_members').select('organization_id,role').eq('user_id',user_id)
 if(targetError)return reply('No se pudo verificar la cuenta',500)
 if(!members?.some(m=>m.organization_id===org))return reply('Miembro no encontrado',404)
 if(members.some(m=>m.organization_id!==org))return reply('Cuenta compartida con otra organización; requiere soporte',409)
 if(user_id===caller.id||members.some(m=>m.role==='master_admin'))return reply('Las cuentas de administrador maestro requieren soporte',403)
 const {data,error}=await admin.auth.admin.updateUserById(user_id,{email:normalized,email_confirm:true})
 if(error)return reply(error.code==='email_exists'?'Correo ya registrado':'No se pudo cambiar el correo',error.code==='email_exists'?409:400)
 if(data.user?.email!==normalized)return reply('No se pudo confirmar el cambio',500)
 return new Response(JSON.stringify({email:normalized}),{status:200,headers})
 }catch(e){console.error('update-user-email failed');return reply('Error interno',500)}
})
