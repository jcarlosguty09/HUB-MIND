// supabase-client.js — HUB MIND v3 (with Auth)

const SUPABASE_URL  = 'https://lvygabtezorvdcbmclxn.supabase.co';
const SUPABASE_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imx2eWdhYnRlem9ydmRjYm1jbHhuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODI3NTcyMTcsImV4cCI6MjA5ODMzMzIxN30.Nh0QWZPYfoB5imz6akSvKLkVUkV2oXKpP-RfxfAoiU0';

// ---- AUTH ----
const Auth = {
  _session: null,
  _refreshPromise: null,

  async signIn(email, password, remember = true) {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        'apikey': SUPABASE_ANON,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error_description || data.message || 'Error al iniciar sesión');
    this._session = data;
    // Always save to localStorage — "remember me" controls whether we clear on logout
    localStorage.setItem('hm-session', JSON.stringify(data));
    localStorage.setItem('hm-remember', remember ? '1' : '0');
    return data;
  },

  async signOut() {
    const token = this.getToken();
    if (token) {
      await fetch(`${SUPABASE_URL}/auth/v1/logout`, {
        method: 'POST',
        headers: { 'apikey': SUPABASE_ANON, 'Authorization': `Bearer ${token}` },
      }).catch(() => {});
    }
    this._session = null;
    localStorage.removeItem('hm-session');
    localStorage.removeItem('hm-remember');
  },

  loadSession() {
    const saved = localStorage.getItem('hm-session');
    if (saved) {
      try { this._session = JSON.parse(saved); } catch { this._session = null; }
    }
    return this._session;
  },

  // Refresh the access token using the refresh token.
  // Single-flight: if several requests detect expiry at the same time,
  // they all wait for ONE refresh instead of rotating the refresh token concurrently.
  async refreshSession() {
    if (this._refreshPromise) return this._refreshPromise;

    const refreshToken = this._session?.refresh_token;
    if (!refreshToken) return false;

    this._refreshPromise = (async () => {
      try {
        const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
          method: 'POST',
          headers: {
            'apikey': SUPABASE_ANON,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ refresh_token: refreshToken }),
        });
        if (!res.ok) return false;

        const data = await res.json();
        if (!data?.access_token || !data?.refresh_token) return false;

        this._session = data;
        localStorage.setItem('hm-session', JSON.stringify(data));
        return true;
      } catch (e) {
        console.warn('[Auth] refresh failed:', e?.message || e);
        return false;
      } finally {
        this._refreshPromise = null;
      }
    })();

    return this._refreshPromise;
  },

  // Check if access token is expired (with 60s buffer)
  isTokenExpired() {
    const expiresAt = this._session?.expires_at;
    if (!expiresAt) return true;
    return Date.now() / 1000 > expiresAt - 60;
  },

  getToken() {
    return this._session?.access_token || null;
  },

  getUser() {
    return this._session?.user || null;
  },

  isLoggedIn() {
    return !!this.getToken();
  },
};

// ---- DB REQUEST (authenticated) ----
async function sbReq(method, path, body = null, prefer = 'return=representation') {
  if (!Auth.getToken()) throw new Error('No autenticado');

  const request = async () => {
    const token = Auth.getToken();
    const opts = {
      method,
      headers: {
        'apikey':        SUPABASE_ANON,
        'Authorization': `Bearer ${token}`,
        'Content-Type':  'application/json',
        'Prefer':        prefer,
      },
    };
    if (body !== null && body !== undefined) opts.body = JSON.stringify(body);
    return fetch(`${SUPABASE_URL}/rest/v1/${path}`, opts);
  };

  // Normal request first. If the access token expired between checks,
  // refresh once and replay the exact request with the new token.
  let res = await request();

  if (res.status === 401) {
    console.warn('[Auth] REST 401; refreshing session and retrying once...');
    const refreshed = await Auth.refreshSession();

    if (refreshed) {
      res = await request();
    }

    // Only end the local session after refresh failed, or the retried
    // request is still unauthorized. A transient first 401 no longer logs the user out.
    if (!refreshed || res.status === 401) {
      await Auth.signOut();
      throw new Error('Sesión expirada');
    }
  }

  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    const error = new Error(e.message || `HTTP ${res.status}`);
    error.code = e.code; error.status = res.status;
    throw error;
  }
  return res.status === 204 ? null : res.json();
}

// ---- SCORES ----
// Shared score ranking: parse explicit formats without modifying original scores.
// Ambiguous multiple stations, split scores and bare hyphen/slash values remain unranked.
const ScoreRank = {
 value(raw) {
  let s=String(raw??'').trim().toLowerCase();
  s=s.replace(/\s+(?:rx|scaled)\s*$/,'').trim();
  // Explicit load annotation on an otherwise complete result; don't parse a load alone as a note.
  const annotated=s.match(/^(.+?)(?:\s*[@;/]\s*|\s+)(\d+(?:\.\d+)?\s*(?:lbs?|kg))$/);
  if(annotated && /[:+]|\b(?:rondas?|rounds?|rnds?|r)\b/.test(annotated[1])) s=annotated[1].trim();
  s=s.replace(/^(\d+\s*\+\s*\d+)\s*@\s*\d+(?:\.\d+)?$/,'$1');
  let m=s.match(/^(?:time\s*)?cap\s*\+\s*(\d+)$/);
  if(m)return {kind:'time',n:Number(m[1]),r:0,capped:true};
  m=s.match(/^(\d+:\d{2}(?::\d{2})?)(?:\s*(?:min(?:s|utos?)?))?$/);
  if(m){const p=m[1].split(':').map(Number);if(p.slice(1).some(n=>n>=60))return null;return {kind:'time',n:p.reduce((a,b)=>a*60+b,0),r:0};}
  m=s.match(/^(\d+(?:\.\d+)?)\s*(?:min(?:s|utos?)?)$/);
  if(m)return {kind:'time',n:Number(m[1])*60,r:0};
  m=s.match(/^(\d+)\s*(?:rondas?|rounds?|rnds?|r)(?:\s*(?:\+|y)?\s*(\d+)\s*(reps?|cals?|calor[ií]as?|mts?|metros?|shuttle runs?)?)?$/);
  if(m){const unit=m[3]||'';const kind=/^cal/.test(unit)?'rounds:cal':/^(?:mt|metro)/.test(unit)?'rounds:m':/^shuttle/.test(unit)?'rounds:shuttle':'rounds';return {kind,n:Number(m[1]),r:Number(m[2]||0)};}
  if (/^\d+\s*\+\s*\d+$/.test(s)){const [n,r]=s.split('+').map(Number);return {kind:'rounds',n,r};}
  m=s.match(/^(\d+(?:\.\d+)?)\s*(lb|lbs|kg|reps|cal|cals|m|km)?$/);
  if(m)return {kind:(m[2]||'number').replace(/^lbs$/,'lb').replace(/^cals$/,'cal'),n:Number(m[1]),r:0};
  return null;
 },
 completed(s){return !!s.completed||/^(?:done|completad[oa])$/i.test(String(s.score??'').trim());},
 eligible(s){return !this.completed(s)&&this.value(s.score)!==null;},
 direction(scores){const types=new Set(scores.filter(s=>this.eligible(s)).map(s=>this.value(s.score).kind==='time'||s.score_type==='low'?'low':'high'));return types.size>1?'mixed':types.values().next().value||'high';},
 comparable(scores){const valid=scores.filter(s=>this.eligible(s));return valid.length>0&&this.direction(valid)!=='mixed'&&new Set(valid.map(s=>this.value(s.score).kind)).size===1&&new Set(valid.map(s=>s.category||'rx')).size===1;},
 // Rows may share the UI, but a podium is computed inside each category only.
 rows(scores,limit=Infinity,includeUnranked=true){
  const categories=[...new Set(scores.map(s=>s.category||'rx'))].sort((a,b)=>a.localeCompare(b));
  return categories.flatMap(category=>{
   const group=scores.filter(s=>(s.category||'rx')===category);
   const valid=group.filter(s=>this.eligible(s)),type=this.direction(group),comparable=this.comparable(group);
   if(comparable)valid.sort((a,b)=>this.compare(a,b,type));
   return [...valid.slice(0,limit).map(s=>({s,category,rank:comparable?valid.filter(other=>this.compare(other,s,type)<0).length:-1})),
    ...(includeUnranked?group.filter(s=>!this.eligible(s)).map(s=>({s,category,rank:-1})):[])];
  });
 },
 compare(a,b,type){const x=this.value(a.score),y=this.value(b.score);if(!x||!y)return x?-1:y?1:0;if(x.kind!==y.kind)return x.kind.localeCompare(y.kind);if(x.kind==='time'){if(!!x.capped!==!!y.capped)return x.capped?1:-1;return x.n-y.n;}if(type==='mixed')return 0;return (type==='low'?1:-1)*((x.n-y.n)||(x.r-y.r));}
};

const ScoreAPI = {
  // Save score (admin/coach can pass any userId; atleta uses their own)
  async save(date, classId, userId, score, scoreType = null, category = 'rx', completed = false) {
    try {
      // New athlete submissions inherit the existing class order, if consistent.
      // Explicit coach choices are preserved; mixed historic data needs review.
      if (ScoreRank.value(score)?.kind==='time') scoreType='low';
      if (scoreType == null) {
        const existing = await this.getLeaderboard(date, classId);
        const order = ScoreRank.direction(existing);
        scoreType = order === 'low' ? 'low' : 'high';
      }
      const token = Auth.getToken();
      const res = await fetch(`${SUPABASE_URL}/rest/v1/wod_scores?on_conflict=organization_id,date,class_id,user_id`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify({
          date, class_id: classId, user_id: userId,
          score, score_type: scoreType,
          category, completed,
          updated_at: new Date().toISOString()
        }),
      });
      
      if (!res.ok) {
  const err = await res.text();
  console.error('ScoreAPI.save ERROR:', res.status, err);
  return false;
}

return true;
  
    } catch(e) { console.error('ScoreAPI.save:', e); return false; }
  },
  // Get all scores for a date+class (for leaderboard)
  async getLeaderboard(date, classId) {
    try {
      const rows = await sbReq('GET', `wod_scores?select=*&date=eq.${date}&class_id=eq.${classId}`);
      return rows || [];
    } catch(e) { return []; }
  },
// Cambiar el tipo de orden (high/low) para todos los scores de un día+clase
  async setScoreType(date, classId, scoreType) {
    try {
      const token = Auth.getToken();
      const res = await fetch(
        `${SUPABASE_URL}/rest/v1/wod_scores?date=eq.${date}&class_id=eq.${classId}`,
        {
          method: 'PATCH',
          headers: {
            'apikey': SUPABASE_ANON,
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
            'Prefer': 'return=minimal',
          },
          body: JSON.stringify({ score_type: scoreType }),
        }
      );
      return res.ok;
    } catch(e) { console.error('ScoreAPI.setScoreType:', e); return false; }
  },
  // Get all scores for a specific date (all classes)
  async getAllForDate(date) {
    try {
      const rows = await sbReq('GET', `wod_scores?select=*&date=eq.${date}`);
      return rows || [];
    } catch(e) { return []; }
  },

 // Get scores for a specific user on a date
  async getForDate(date) {
    try {
      const userId = Auth.getUser()?.id;
      const rows = await sbReq('GET', `wod_scores?select=*&date=eq.${date}&user_id=eq.${userId}`);
      const map = {};
      for (const r of rows) map[r.class_id] = {
        score: r.score,
        scoreType: r.score_type,
        category: r.category || 'rx',
        completed: r.completed || false,
      };
      return map;
    } catch(e) { return {}; }
  },

  // Delete a score
  async delete(date, classId, userId) {
    try {
      const token = Auth.getToken();
      const res = await fetch(
        `${SUPABASE_URL}/rest/v1/wod_scores?date=eq.${date}&class_id=eq.${classId}&user_id=eq.${userId}`,
        {
          method: 'DELETE',
          headers: {
            'apikey': SUPABASE_ANON,
            'Authorization': `Bearer ${token}`,
          },
        }
      );
      return res.ok;
    } catch(e) { return false; }
  },
};

// ---- CHECKINS ----
const CheckinAPI = {
  async getForDate(date) {
    try {
      const start = `${date}T06:00:00`;
      const d = new Date(`${date}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + 1);
      const nextDate = d.toISOString().slice(0, 10);
      const end = `${nextDate}T06:00:00`;

      const rows = await sbReq('GET',
        `checkins?select=*&timestamp=gte.${start}&timestamp=lt.${end}&order=timestamp.desc&limit=200`
      );
      return rows || [];
    } catch(e) { console.warn('CheckinAPI.getForDate:', e.message); return []; }
  },

  // Assign/confirm a regular class or record a second distinct class.
  async assignClass(checkinId, classScheduleId) {
    return sbReq('POST','rpc/attendance_record_class',{p_checkin:checkinId,p_class:classScheduleId,p_additional:false});
  },
  async addClass(checkinId,classScheduleId) {
    return sbReq('POST','rpc/attendance_record_class',{p_checkin:checkinId,p_class:classScheduleId,p_additional:true});
  },
  async recordActivity(checkinId, activity, additional=false) {
    if (!activity?.id || !['regular','booking'].includes(activity.kind)) throw new Error('Selecciona una actividad');
    try {
      return await sbReq('POST','rpc/activity_record_attendance_v3',{
        p_checkin:checkinId,p_kind:activity.kind,p_schedule:activity.id,p_additional:additional
      });
    } catch (e) {
      // Compatible con V2 antes de la instalación. Nunca repetir una mutación
      // ante un error de negocio, permisos, red o un timeout.
      if (e.code !== 'PGRST202' || activity.kind !== 'regular') throw e;
      return additional ? this.addClass(checkinId,activity.id) : this.assignClass(checkinId,activity.id);
    }
  },
// Check-in manual para gente nueva/sin perfil
  async createManual(name, phone, email) {
    try {
      const token = Auth.getToken();
      const res = await fetch(`${SUPABASE_URL}/rest/v1/checkins`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Prefer': 'return=minimal',
        },
        body: JSON.stringify({
          is_manual: true,
          manual_name: name,
          manual_phone: phone || null,
          manual_email: email || null,
          verify_type: 'manual',
          timestamp: new Date().toISOString(),
        }),
      });
      return res.ok;
    } catch(e) { console.error('CheckinAPI.createManual:', e); return false; }
  },
    // ¿Ya tiene check-in hoy este usuario?
  async hasCheckinToday(userId) {
    try {
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
      const start = `${today}T06:00:00`;
      const d = new Date(`${today}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + 1);
      const end = `${d.toISOString().slice(0,10)}T06:00:00`;
      const rows = await sbReq('GET',
        `checkins?select=id&user_id=eq.${userId}&timestamp=gte.${start}&timestamp=lt.${end}&limit=1`);
      return (rows || []).length > 0;
    } catch(e) { console.warn('CheckinAPI.hasCheckinToday:', e.message); return false; }
  },

  // Check-in manual para un atleta YA registrado
  async createForUser(userId, fullName) {
    try {
      // Defense in depth: the UI check alone cannot prevent a duplicate when
      // a face scan arrives between selecting an athlete and pressing save.
      // A database-side uniqueness/ingestion rule is still required for races.
      if (await this.hasCheckinToday(userId)) {
        throw new Error('Este atleta ya tiene un check-in hoy');
      }
      const token = Auth.getToken();
      const res = await fetch(`${SUPABASE_URL}/rest/v1/checkins`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Prefer': 'return=minimal',
        },
        body: JSON.stringify({
          user_id: userId,
          is_manual: true,
          manual_name: fullName || null,
          verify_type: 'manual',
          timestamp: new Date().toISOString(),
        }),
      });
      return res.ok;
    } catch(e) { console.error('CheckinAPI.createForUser:', e); return false; }
  },
  async deleteCheckin(checkinId) {
    try {
      return await sbReq('POST', 'rpc/delete_checkin_v23', { p_checkin_id: checkinId });
    } catch (e) {
      console.error('CheckinAPI.deleteCheckin:', e);
      throw e;
    }
  },

  async subscribeToNew(callback) {
    return setInterval(async () => {
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
      const rows = await CheckinAPI.getForDate(today);
      callback(rows);
    }, 10000);
  },
};

// ---- ATHLETES ----
const AthleteAPI = {
  _cache: null,
  async list() {
    if (this._cache) return this._cache;
    try {
      // Get athlete profiles merged with full names from profiles table
      const [athletes, profiles] = await Promise.all([
        sbReq('GET', 'athlete_profiles?select=*'),
        sbReq('GET', 'profiles?select=id,full_name,avatar_url'),
      ]);
      const profileMap = {};
      (profiles || []).forEach(p => { profileMap[p.id] = p; });
      this._cache = (athletes || []).map(a => ({
        ...a,
        display_name: profileMap[a.id]?.full_name || a.display_name,
        avatar_url:   profileMap[a.id]?.avatar_url || null,
      })).sort((a, b) => a.display_name.localeCompare(b.display_name));
      return this._cache;
    } catch(e) { console.warn('AthleteAPI.list:', e.message); return []; }
  },
  clearCache() { this._cache = null; },
};

// ---- CREATE USER (admin/coach via Edge Function) ----
const AdminAPI = {
  async createUser(email, password, role, fullName, options = {}) {
    try {
      const actorRole = await RoleAPI.getRole();
      if (!(actorRole === 'master_admin' || (['admin','coach'].includes(actorRole) && role === 'atleta'))) {
        throw new Error('No tienes permisos para crear usuarios con ese rol');
      }
      const token = Auth.getToken();

      const body = {
        email,
        password,
        role,
        full_name: fullName
      };

      if (options.phone) body.phone = options.phone;
      if (options.lead_id) body.lead_id = options.lead_id;

      const res = await fetch(`${SUPABASE_URL}/functions/v1/create-user`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || `HTTP ${res.status}`);
      }

      return await res.json();

    } catch(e) {
      throw e;
    }
  },
};

// ---- PASSWORD CHANGE ----
const PasswordAPI = {
  async change(newPassword) {
    const token = Auth.getToken();
    const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      method: 'PUT',
      headers: {
        'apikey': SUPABASE_ANON,
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ password: newPassword }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || 'Error al cambiar contraseña');
    }
    return true;
  },
};

// ---- PROFILES ----
const ProfileAPI = {
  _cache: {},

  async get(userId) {
    if (this._cache[userId]) return this._cache[userId];
    try {
      const rows = await sbReq('GET', `profiles?select=*&id=eq.${userId}&limit=1`);
      const profile = rows?.[0] || null;
      if (profile) this._cache[userId] = profile;
      return profile;
    } catch(e) { return null; }
  },

  async getMany(userIds) {
    if (!userIds.length) return {};
    try {
      const ids = userIds.join(',');
      const rows = await sbReq('GET', `profiles?select=*&id=in.(${ids})`);
      const map = {};
      for (const r of rows) { map[r.id] = r; this._cache[r.id] = r; }
      return map;
    } catch(e) { return {}; }
  },

  async save(userId, fullName, avatarUrl, gender) {
    try {
      const token = Auth.getToken();
      const body = { id: userId, full_name: fullName, updated_at: new Date().toISOString() };
      if (avatarUrl !== undefined) body.avatar_url = avatarUrl;
      if (gender !== undefined) body.gender = gender;
      const res = await fetch(`${SUPABASE_URL}/rest/v1/profiles?on_conflict=id`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify(body),
      });
      if (res.ok) { this._cache[userId] = { ...this._cache[userId], full_name: fullName, avatar_url: avatarUrl }; }
      return res.ok;
    } catch(e) { return false; }
  },

  async uploadAvatar(userId, file) {
    try {
      const token = Auth.getToken();
      const ext  = file.name.split('.').pop();
      const path = `${userId}/avatar.${ext}`;
      const res  = await fetch(`${SUPABASE_URL}/storage/v1/object/avatars/${path}`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Content-Type': file.type,
          'x-upsert': 'true',
        },
        body: file,
      });
      if (!res.ok) throw new Error('Upload failed');
      return `${SUPABASE_URL}/storage/v1/object/public/avatars/${path}`;
    } catch(e) { console.error('uploadAvatar:', e); return null; }
  },

  getInitials(name, email) {
    if (name) return name.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2);
    return (email || '?')[0].toUpperCase();
  },

  clearCache() { this._cache = {}; },
};

// ---- ORGANIZATION MEMBER ----
const OrganizationMemberAPI = {

  async getMine() {
    try {
      const userId = Auth.getUser()?.id;
      if (!userId) return null;

      const rows = await sbReq(
        'GET',
        `organization_members?select=role,is_active,membership_channel,membership_subtype,membership_expires&user_id=eq.${userId}&is_active=eq.true&limit=1`
      );

      return rows?.[0] || null;

    } catch(e) {
      console.warn('OrganizationMemberAPI.getMine:', e.message);
      return null;
    }
  },

};

// ---- PODIUMS ----
const PodiumAPI = {
  async getForUser(userId) {
    try {
      const org=await sbReq('POST','rpc/current_organization_id',{});
      if(!org)throw Error('Organización no disponible');
      const mine=[];
      for(let offset=0;;offset+=500){const page=await sbReq('GET',`wod_scores?select=*&organization_id=eq.${org}&user_id=eq.${userId}&order=date.desc,class_id&limit=500&offset=${offset}`);mine.push(...page);if(page.length<500)break;}
      let gold=0,silver=0,bronze=0;
      const dates=[...new Set(mine.filter(s=>ScoreRank.eligible(s)).map(s=>s.date))];
      for(let i=0;i<dates.length;i+=20){
        const batch=dates.slice(i,i+20);
        const all=[];
        for(let offset=0;;offset+=500){
          const page=await sbReq('GET',`wod_scores?select=*&organization_id=eq.${org}&date=in.(${batch.join(',')})&order=date,class_id,user_id&limit=500&offset=${offset}`);
          all.push(...page);if(page.length<500)break;
        }
        for(const m of mine.filter(s=>batch.includes(s.date)&&ScoreRank.eligible(s))){
          const kind=ScoreRank.value(m.score).kind;
          const peers=all.filter(s=>s.date===m.date&&s.class_id===m.class_id&&(s.category||'rx')===(m.category||'rx')&&ScoreRank.eligible(s)&&ScoreRank.value(s.score).kind===kind);
          const pos=peers.filter(s=>ScoreRank.compare(s,m,m.score_type||'high')<0).length;
          if(pos===0)gold++;else if(pos===1)silver++;else if(pos===2)bronze++;
        }
      }
      return {gold,silver,bronze};
    }catch(e){console.warn('PodiumAPI',e.message);return {gold:0,silver:0,bronze:0};}
  },

  async getRecentScores(userId, limit = 10) {
    try {
      const org=await sbReq('POST','rpc/current_organization_id',{});if(!org)throw Error('Organización no disponible');
      const rows = await sbReq('GET', `wod_scores?select=*&organization_id=eq.${org}&user_id=eq.${userId}&order=date.desc,class_id&limit=${limit}`);
      return rows || [];
    } catch(e) { return []; }
  },
};

// ---- ROLE ----
const RoleAPI = {
  async getRole() {
    try {
      const userId = Auth.getUser()?.id;
      // Seguridad: si no podemos identificar al usuario, nunca elevamos privilegios.
      if (!userId) return 'atleta';

      const rows = await sbReq(
        'GET',
        `organization_members?select=role&user_id=eq.${userId}&is_active=eq.true&limit=1`
      );

      const orgRole = rows?.[0]?.role;

      // Compatibilidad temporal con el frontend viejo
      const role = orgRole === 'member' ? 'atleta' : orgRole;

      console.log('[Role] userId:', userId, 'role:', role);

      return role || 'atleta';

    } catch(e) {
      console.warn('[Role] getRole error:', e.message);
      // Fail closed: un fallo de red/RLS no debe convertir a alguien en coach.
      return 'atleta';
    }
  },
};

// ---- CLASS SCHEDULE ----
const ScheduleAPI = {
  _cache: null,
  async getAll(org=null) {
    org = org || await sbReq('POST','rpc/current_organization_id',{});
    if (!org) throw new Error('Organización no disponible');
    if (this._cache?.org === org && Date.now()-this._cache.at < 60000) return this._cache.rows;
    const rows = await sbReq('GET', `class_schedule?select=*&organization_id=eq.${encodeURIComponent(org)}&order=day_of_week.asc,sort_order.asc`);
    this._cache = {org,at:Date.now(),rows:rows || []};
    return this._cache.rows;
  },

  isActive(row,date) {
    const from = row.valid_from, until = row.valid_until;
    return (!from || from === '-infinity' || from <= date)
      && (!until || until === 'infinity' || date < until);
  },

  forDate(rows,date) {
    const day = new Date(date+'T12:00:00Z').getUTCDay();
    return rows.filter(c => Number(c.day_of_week) === day && this.isActive(c,date));
  },

  async getForDay(dayOfWeek,date=new Date().toLocaleDateString('en-CA',{timeZone:'America/Mexico_City'})) {
    const all = await this.getAll();
    return all.filter(c => Number(c.day_of_week) === dayOfWeek && this.isActive(c,date));
  },

  async getActivityDay(date) {
    const org = await sbReq('POST','rpc/current_organization_id',{});
    if (!org) throw new Error('Organización no disponible');
    try {
      const rows = await sbReq('POST','rpc/activity_day_v3',{p_org:org,p_day:date});
      if (!Array.isArray(rows)) throw new Error('Catálogo no disponible');
      return {v3:true,activities:rows};
    } catch(e) {
      if (e.code !== 'PGRST202') throw e;
      const rows = this.forDate(await this.getAll(org),date);
      return {v3:false,activities:rows.map(c=>({...c,kind:'regular'}))};
    }
  },

  clearCache() { this._cache = null; },
};
// Select effective access by CDMX calendar date, not by newest INSERT.
const MembershipDates = {
  today() {
    const parts = new Intl.DateTimeFormat('en-CA',{timeZone:'America/Mexico_City',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
    const value = Object.fromEntries(parts.map(x=>[x.type,x.value]));
    return value.year+'-'+value.month+'-'+value.day;
  },
  select(rows, today = this.today()) {
    const valid = x => x.status==='active' && x.starts_at<=today && (!x.expires_at||x.expires_at>=today);
    const newest=(a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||''))||String(a.id).localeCompare(String(b.id));
    const current=[...rows].filter(valid).sort((a,b)=>String(b.expires_at||'9999-12-31').localeCompare(String(a.expires_at||'9999-12-31'))||newest(a,b))[0]||null;
    const historical=[...rows].filter(x=>x.starts_at<=today).sort((a,b)=>String(b.starts_at).localeCompare(String(a.starts_at))||newest(a,b))[0]||null;
    const scheduled=[...rows].filter(x=>x.status==='active'&&x.starts_at>today&&(!x.expires_at||x.expires_at>=x.starts_at)).sort((a,b)=>String(a.starts_at).localeCompare(String(b.starts_at))||newest(a,b))[0]||null;
    return {current,historical,scheduled,effective:current||historical};
  }
};

// ---- MEMBERSHIP ENGINE V2 ----
const MembershipEngineAPI = {
  async listPlansStrict() {
    return sbReq('GET', 'membership_plans?select=id,name,code,access_type,weekly_limit,included_classes,duration_days&is_active=eq.true&order=name.asc');
  },

  async listPlans() {
    try {
      const rows = await sbReq('GET', 'membership_plans?select=id,name,code,access_type,weekly_limit,included_classes,duration_days,is_active&is_active=eq.true&order=name.asc');
      return rows || [];
    } catch (e) { console.warn('MembershipEngineAPI.listPlans:', e.message); return []; }
  },

  async listMemberships() {
    try {
      // Memberships are the primary dataset. Read the ledger directly so a
      // balance-view permission/schema issue can never hide every membership.
      const org=await sbReq('POST','rpc/current_organization_id',{});
      if(typeof org!=='string'||!org) throw new Error('Organización no disponible');
      const rows = await sbReq('GET', 'member_memberships?select=id,user_id,plan_id,channel,starts_at,expires_at,status,amount_paid,source_label,created_at&organization_id=eq.'+encodeURIComponent(org)+'&order=created_at.desc');
      let ledger = [];
      try {
        ledger = await sbReq('GET', 'membership_credit_ledger?select=membership_id,quantity&organization_id=eq.'+encodeURIComponent(org));
      } catch (balanceError) {
        console.warn('MembershipEngineAPI.listMemberships ledger:', balanceError.message);
      }
      const balanceMap = {};
      (ledger || []).forEach(x => {
        balanceMap[x.membership_id] = (balanceMap[x.membership_id] || 0) + Number(x.quantity || 0);
      });
      return (rows || []).map(x => ({ ...x, credit_balance: balanceMap[x.id] ?? 0 }));
    } catch (e) { console.warn('MembershipEngineAPI.listMemberships:', e.message); return []; }
  },

  async getMineV2() {
    try {
      const userId = Auth.getUser()?.id;
      if (!userId) return null;
      const org = await sbReq('POST','rpc/current_organization_id',{});
      if (typeof org!=='string'||!org) return null;
      const rows = await sbReq('GET', `member_memberships?select=id,user_id,plan_id,channel,starts_at,expires_at,status,amount_paid,source_label,created_at&organization_id=eq.${encodeURIComponent(org)}&user_id=eq.${encodeURIComponent(userId)}&order=created_at.desc`);
      const selected = MembershipDates.select(rows || []);
      const mm = selected.effective;
      if (!mm && !selected.scheduled) return null;
      async function getPlan(row) {
        if (!row?.plan_id) return null;
        const plans = await sbReq('GET', `membership_plans?select=id,name,code,access_type,weekly_limit,included_classes,duration_days&organization_id=eq.${encodeURIComponent(org)}&id=eq.${encodeURIComponent(row.plan_id)}&limit=1`);
        return plans?.[0] || null;
      }
      const plan = await getPlan(mm);
      const upcoming = selected.scheduled ? {...selected.scheduled,plan:await getPlan(selected.scheduled)} : null;
      if (!mm) return {is_scheduled_only:true,scheduled:upcoming};
      let creditBalance = 0;
      if (plan?.access_type === 'class_pack') {
        const ledger = await sbReq('GET', `membership_credit_ledger?select=quantity&organization_id=eq.${encodeURIComponent(org)}&membership_id=eq.${encodeURIComponent(mm.id)}`);
        creditBalance = (ledger || []).reduce((sum, x) => sum + Number(x.quantity || 0), 0);
      }
      return { ...mm, plan, credit_balance: creditBalance, is_effective:Boolean(selected.current), scheduled:upcoming };
    } catch (e) { console.warn('MembershipEngineAPI.getMineV2:', e.message); return null; }
  },

  async saveAccess({ userId, channel, planId, startsAt, expiresAt, amountPaid }) {
    const payload = {
      p_user_id: userId,
      p_channel: channel,
      p_plan_id: channel === 'hubmind' ? planId : null,
      p_starts_at: startsAt,
      p_expires_at: expiresAt || null,
      p_amount_paid: amountPaid === '' || amountPaid == null ? null : Number(amountPaid),
    };
    return sbReq('POST', 'rpc/set_member_access_v23', payload);
  },

  async assignMembership({ userId, planId, startsAt, expiresAt, amountPaid, channel = 'hubmind' }) {
    return this.saveAccess({ userId, channel, planId, startsAt, expiresAt, amountPaid });
  },

  async renewMembership(membershipId, { userId, planId, startsAt, expiresAt, amountPaid, channel = 'hubmind' }) {
    if (!userId) throw new Error('Falta el usuario de la membresía');
    return this.saveAccess({ userId, channel, planId, startsAt, expiresAt, amountPaid });
  },
};

// ---- MEMBERS (admin only) ----
const MemberAPI = {
  async updateEmail(userId,email) {
    const res = await fetch(SUPABASE_URL+'/functions/v1/update-user-email',{
      method:'POST',headers:{apikey:SUPABASE_ANON,Authorization:'Bearer '+Auth.getToken(),'Content-Type':'application/json'},
      body:JSON.stringify({user_id:userId,email})
    });
    const data=await res.json().catch(()=>({}));
    if(!res.ok || data.email!==email) throw Error(data.message || 'Función de correo no disponible');
    return data;
  },
  async list() {
    try {
      const rows = await sbReq('GET', 'members_admin?select=*&order=role.asc,full_name.asc');
      return rows || [];
    } catch(e) { console.warn('MemberAPI.list:', e.message); return []; }
  },

  // Revisa si un ZK ID ya está asignado a OTRO usuario. Devuelve el nombre o null.
  async zkIdInUse(zkUserId, exceptUserId) {
    try {
      const rows = await sbReq('GET', `zk_user_map?select=user_id,full_name&zk_user_id=eq.${encodeURIComponent(zkUserId)}`);
      const other = (rows || []).find(r => r.user_id !== exceptUserId);
      return other ? (other.full_name || 'otro miembro') : null;
    } catch(e) { return null; }
  },

  // Asigna (o reasigna) el ZK ID a un miembro y actualiza sus check-ins.
  async setZkId(userId, zkUserId, fullName) {
    try {
      const token = Auth.getToken();
      // 1. Borrar cualquier mapeo previo de este usuario (por si tenía otro ZK ID)
      await fetch(`${SUPABASE_URL}/rest/v1/zk_user_map?user_id=eq.${userId}`, {
        method: 'DELETE',
        headers: { 'apikey': SUPABASE_ANON, 'Authorization': `Bearer ${token}` },
      });
      // 2. Insertar el nuevo mapeo
      const res = await fetch(`${SUPABASE_URL}/rest/v1/zk_user_map`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify({ zk_user_id: zkUserId, user_id: userId, full_name: fullName }),
      });
      if (!res.ok) return false;
      // Asociar PIN no autoriza actualizar registros históricos: pueden existir PIN reutilizados.
      return true;
    } catch(e) { console.error('MemberAPI.setZkId:', e); return false; }
  },
  
// Asignar tipo de membresía a un miembro dentro de la organización actual
async setMembership(userId, channel, subtype, expires) {
  try {
    console.log('NEW setMembership running', {
      userId,
      channel,
      subtype,
      expires
    });

    const token = Auth.getToken();

    // Obtener la organización actual del usuario autenticado
    const orgRes = await fetch(
      `${SUPABASE_URL}/rest/v1/rpc/current_organization_id`,
      {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
      }
    );

    if (!orgRes.ok) {
      console.error(
        'MemberAPI.setMembership organization ERROR:',
        await orgRes.text()
      );
      return false;
    }

    const organizationId = await orgRes.json();

    if (!organizationId) {
      console.error('MemberAPI.setMembership: no organization found');
      return false;
    }

    // Actualizar la membresía de este usuario SOLO en este gimnasio
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/organization_members` +
      `?organization_id=eq.${organizationId}` +
      `&user_id=eq.${userId}`,
      {
        method: 'PATCH',
        headers: {
          'apikey': SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Prefer': 'return=minimal',
        },
        body: JSON.stringify({
          membership_channel: channel || null,
          membership_subtype: subtype || null,
          membership_expires: expires || null,
        }),
      }
    );

    if (!res.ok) {
      console.error(
        'MemberAPI.setMembership ERROR:',
        res.status,
        await res.text()
      );
      return false;
    }

    return true;

  } catch (e) {
    console.error('MemberAPI.setMembership:', e);
    return false;
  }
},

  // Editar datos básicos del perfil (admin)
  async updateProfile(userId, { full_name, gender, birth_date, phone }) {
    try {
      const body = {};
      if (full_name  !== undefined) body.full_name  = full_name;
      if (gender     !== undefined) body.gender     = gender;
      if (birth_date !== undefined) body.birth_date = birth_date || null;
      if (phone      !== undefined) body.phone      = phone || null;
      const token = Auth.getToken();
      const res = await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${userId}`, {
        method: 'PATCH',
        headers: {
          'apikey': SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Prefer': 'return=minimal',
        },
        body: JSON.stringify(body),
      });
      return res.ok;
    } catch(e) { console.warn('MemberAPI.updateProfile:', e.message); return false; }
  },

 
 // Cambiar rol dentro de la organización actual (admin)
async setRole(userId, role) {
  try {
    if (await RoleAPI.getRole() !== 'master_admin') {
      console.warn('Solo Admin Maestro puede modificar roles');
      return false;
    }
    const token = Auth.getToken();

    // El frontend todavía usa "atleta".
    // La arquitectura nueva usa el nombre genérico "member".
    const orgRole = role === 'atleta' ? 'member' : role;

    const orgRes = await fetch(
      `${SUPABASE_URL}/rest/v1/rpc/current_organization_id`,
      {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
      }
    );

    if (!orgRes.ok) {
      console.error(
        'MemberAPI.setRole organization ERROR:',
        await orgRes.text()
      );
      return false;
    }

    const organizationId = await orgRes.json();

    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/organization_members` +
      `?organization_id=eq.${organizationId}` +
      `&user_id=eq.${userId}`,
      {
        method: 'PATCH',
        headers: {
          'apikey': SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Prefer': 'return=minimal',
        },
        body: JSON.stringify({
          role: orgRole
        }),
      }
    );

    if (!res.ok) {
      console.error(
        'MemberAPI.setRole ERROR:',
        res.status,
        await res.text()
      );
      return false;
    }

    return true;

  } catch(e) {
    console.error('MemberAPI.setRole:', e);
    return false;
  }
},

  // Activar / desactivar usuario (admin)
 async setActive(userId, isActive) {
  try {
    console.log('NEW setActive running', {
      userId,
      isActive
    });

    const token = Auth.getToken();

    const orgRes = await fetch(
      `${SUPABASE_URL}/rest/v1/rpc/current_organization_id`,
      {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
      }
    );

    if (!orgRes.ok) {
      console.error(
        'MemberAPI.setActive organization ERROR:',
        await orgRes.text()
      );
      return false;
    }

    const organizationId = await orgRes.json();

    console.log('setActive organization:', organizationId);

    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/organization_members` +
      `?organization_id=eq.${organizationId}` +
      `&user_id=eq.${userId}`,
      {
        method: 'PATCH',
        headers: {
          'apikey': SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Prefer': 'return=minimal',
        },
        body: JSON.stringify({
          is_active: isActive,
        }),
      }
    );

    if (!res.ok) {
      console.error(
        'MemberAPI.setActive ERROR:',
        res.status,
        await res.text()
      );
      return false;
    }

    console.log('MemberAPI.setActive SUCCESS', {
      userId,
      isActive
    });

    return true;

  } catch(e) {
    console.error('MemberAPI.setActive:', e);
    return false;
  }
 }
};
// ---- CRM ----
// Capa de acceso del frontend al CRM de leads.
// RLS en Supabase se encarga de limitar cada operación a la organización actual.
const CRMAPI = {
  async getTrialsDashboard(startDate = null, endDate = null) {
    return await sbReq('POST', 'rpc/crm_trials_dashboard_v2', {
      p_start_date: startDate,
      p_end_date: endDate
    });
  },


  async getAutopilotSummary() {
    try {
      const rows = await sbReq('POST', 'rpc/crm_autopilot_summary_v2', {});
      return Array.isArray(rows) ? (rows[0] || {}) : (rows || {});
    } catch (e) {
      console.warn('CRMAPI.getAutopilotSummary:', e.message);
      return {};
    }
  },

  async runRecoveryEngine() {
    try {
      const result = await sbReq('POST', 'rpc/crm_run_recovery_engine_v2', {});
      return result || {};
    } catch (e) {
      console.warn('CRMAPI.runRecoveryEngine:', e.message);
      return {};
    }
  },

  async getRevenueRecoveryDashboard() {
    try {
      const result = await sbReq('POST', 'rpc/crm_revenue_recovery_dashboard', {});
      return Array.isArray(result) ? (result[0] || {}) : (result || {});
    } catch (e) {
      console.warn('CRMAPI.getRevenueRecoveryDashboard:', e.message);
      return {};
    }
  },

  // Cola comercial inteligente calculada por PostgreSQL.
  // Si el RPC falla, regresamos [] para no romper el CRM operativo.
  async listSalesQueue() {
    try {
      const rows = await sbReq(
        'POST',
        'rpc/crm_sales_queue',
        {}
      );

      return rows || [];

    } catch (e) {
      console.warn('CRMAPI.listSalesQueue:', e.message);
      return [];
    }
  },

  async listLeads() {
    try {
      const rows = await sbReq(
        'GET',
        'crm_leads?select=*&order=created_at.desc'
      );

      return rows || [];

    } catch (e) {
      console.warn('CRMAPI.listLeads:', e.message);
      return [];
    }
  },

  async createLead({
    full_name,
    phone,
    email,
    source = 'other',
    stage = 'new',
    assigned_to = null,
    next_follow_up_at = null,
    notes = null
  }) {
    try {
      const rows = await sbReq(
        'POST',
        'crm_leads',
        {
          full_name,
          phone: phone || null,
          email: email || null,
          source,
          stage,
          assigned_to,
          next_follow_up_at,
          notes
        }
      );

      return rows?.[0] || null;

    } catch (e) {
      console.error('CRMAPI.createLead:', e);
      return null;
    }
  },

  async updateLead(leadId, changes) {
    try {
      const rows = await sbReq(
        'PATCH',
        `crm_leads?id=eq.${leadId}`,
        {
          ...changes,
          updated_at: new Date().toISOString()
        }
      );

      return rows?.[0] || null;

    } catch (e) {
      console.error('CRMAPI.updateLead:', e);
      return null;
    }
  },

  async deleteLead(leadId) {
    try {
      await sbReq(
        'DELETE',
        `crm_leads?id=eq.${leadId}`,
        null,
        'return=minimal'
      );

      return true;

    } catch (e) {
      console.error('CRMAPI.deleteLead:', e);
      return false;
    }
  },

  async moveStage(leadId, stage) {
    return this.updateLead(leadId, { stage });
  },

  async getFollowUps() {
    try {
      const now = new Date().toISOString();

      const rows = await sbReq(
        'GET',
        `crm_leads?select=*&next_follow_up_at=lte.${encodeURIComponent(now)}&stage=not.in.(won,lost)&order=next_follow_up_at.asc`
      );

      return rows || [];

    } catch (e) {
      console.warn('CRMAPI.getFollowUps:', e.message);
      return [];
    }
  },

  async listActivities(leadId) {
    try {
      const rows = await sbReq(
        'GET',
        `crm_activities?select=*&lead_id=eq.${leadId}&order=created_at.desc`
      );

      return rows || [];

    } catch (e) {
      console.warn('CRMAPI.listActivities:', e.message);
      return [];
    }
  },

  async createActivity(leadId, type, note = null, details = {}) {
    try {
      const rows = await sbReq(
        'POST',
        'crm_activities',
        {
          lead_id: leadId,
          type,
          note: note || null,
          outcome: details.outcome || null,
          objection: details.objection || null,
          next_action_at: details.next_action_at || null
        }
      );

      return rows?.[0] || null;

    } catch (e) {
      console.error('CRMAPI.createActivity:', e);
      return null;
    }
  },

  async deleteActivity(activityId) {
    try {
      await sbReq(
        'DELETE',
        `crm_activities?id=eq.${activityId}`,
        null,
        'return=minimal'
      );

      return true;

    } catch (e) {
      console.error('CRMAPI.deleteActivity:', e);
      return false;
    }
  },

  async listStaff() {
    try {
      const rows = await sbReq(
        'GET',
        'crm_sales_team_roster?select=user_id,role,is_active,full_name,avatar_url&is_active=eq.true&order=full_name.asc'
      );
      return (rows || []).map(r => ({
        id: r.user_id,
        role: r.role,
        full_name: r.full_name || 'Sin nombre',
        avatar_url: r.avatar_url || null
      }));
    } catch (e) {
      console.warn('CRMAPI.listStaff:', e.message);
      return [];
    }
  },

  async listSalesTeamCandidates() {
    try {
      return await sbReq('GET', 'crm_sales_team_candidates?select=*&order=full_name.asc') || [];
    } catch (e) {
      console.warn('CRMAPI.listSalesTeamCandidates:', e.message);
      return [];
    }
  },

  async setSalesTeamMember(userId, enabled) {
    try {
      if (enabled) {
        await sbReq('POST', 'crm_sales_team', { user_id: userId, is_active: true }, 'return=representation,resolution=merge-duplicates');
      } else {
        await sbReq('DELETE', `crm_sales_team?user_id=eq.${encodeURIComponent(userId)}`, null, 'return=minimal');
      }
      return true;
    } catch (e) {
      console.error('CRMAPI.setSalesTeamMember:', e);
      return false;
    }
  },

  async listTrials(leadId = null) {
    try {
      let path = 'crm_trials?select=*&order=scheduled_at.desc';
      if (leadId) path += `&lead_id=eq.${encodeURIComponent(leadId)}`;
      return await sbReq('GET', path) || [];
    } catch (e) { console.warn('CRMAPI.listTrials:', e.message); return []; }
  },

  async createTrial({ lead_id, scheduled_at, schedule_id = null, class_name = null, assigned_to = null, notes = null }) {
    try {
      const rows = await sbReq('POST', 'crm_trials', {
        lead_id, scheduled_at, schedule_id, class_name, assigned_to, notes, status: 'scheduled'
      });
      return rows?.[0] || null;
    } catch (e) { console.error('CRMAPI.createTrial:', e); return null; }
  },

  async updateTrial(trialId, changes) {
    try {
      const rows = await sbReq('PATCH', `crm_trials?id=eq.${trialId}`, { ...changes, updated_at: new Date().toISOString() });
      return rows?.[0] || null;
    } catch (e) { console.error('CRMAPI.updateTrial:', e); return null; }
  },

  async deleteTrial(trialId) {
    try { await sbReq('DELETE', `crm_trials?id=eq.${trialId}`, null, 'return=minimal'); return true; }
    catch (e) { console.error('CRMAPI.deleteTrial:', e); return false; }
  },

  async listTasks({ status = null, leadId = null, assignedTo = undefined } = {}) {
    try {
      let path = 'crm_tasks?select=*&order=due_at.asc';

      if (status) path += `&status=eq.${encodeURIComponent(status)}`;
      if (leadId) path += `&lead_id=eq.${encodeURIComponent(leadId)}`;
      if (assignedTo === null) path += '&assigned_to=is.null';
      if (assignedTo) path += `&assigned_to=eq.${encodeURIComponent(assignedTo)}`;

      const rows = await sbReq('GET', path);
      return rows || [];

    } catch (e) {
      console.warn('CRMAPI.listTasks:', e.message);
      return [];
    }
  },

  async createTask({
    lead_id,
    title,
    due_at,
    assigned_to = null,
    note = null
  }) {
    try {
      const rows = await sbReq(
        'POST',
        'crm_tasks',
        {
          lead_id,
          title,
          due_at,
          assigned_to,
          note
        }
      );

      return rows?.[0] || null;

    } catch (e) {
      console.error('CRMAPI.createTask:', e);
      return null;
    }
  },

  async updateTask(taskId, changes) {
    try {
      const rows = await sbReq(
        'PATCH',
        `crm_tasks?id=eq.${taskId}`,
        changes
      );

      return rows?.[0] || null;

    } catch (e) {
      console.error('CRMAPI.updateTask:', e);
      return null;
    }
  },

  async completeFollowupV2(taskId, { channel, outcome, note, nextAt }) {
    const result = await sbReq('POST', 'rpc/crm_complete_followup_v2', {
      p_task_id: taskId, p_channel: channel, p_outcome: outcome,
      p_note: note || null, p_next_at: nextAt || null
    });
    if (result?.ok !== true) throw new Error('No se pudo confirmar el seguimiento');
    return result;
  },

  async completeTask(taskId) {
    return this.updateTask(taskId, {
      status: 'completed',
      completed_at: new Date().toISOString()
    });
  },

  async reopenTask(taskId) {
    return this.updateTask(taskId, {
      status: 'pending',
      completed_at: null
    });
  },

  async deleteTask(taskId) {
    try {
      await sbReq(
        'DELETE',
        `crm_tasks?id=eq.${taskId}`,
        null,
        'return=minimal'
      );

      return true;

    } catch (e) {
      console.error('CRMAPI.deleteTask:', e);
      return false;
    }
  }

};

// ---- REPORTS (admin only) ----
// ---- RETENTION ENGINE V1 (admin / master_admin) ----
const RetentionAPI = {
  async dashboard() {
    try {
      const result = await sbReq('POST', 'rpc/retention_dashboard_v1', {});
      return result || { metrics:{}, members:[] };
    } catch(e) {
      console.warn('RetentionAPI.dashboard:', e.message);
      return { metrics:{}, members:[] };
    }
  }
};

const ReportAPI = {
  // Check-ins en un rango de fechas (para gráficos de asistencia)
  async checkinsInRange(startDate, endDate) {
    try {
      // Convertir a rango UTC considerando CDMX (UTC-6)
      const start = `${startDate}T06:00:00`;
      const d = new Date(`${endDate}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + 1);
      const end = `${d.toISOString().slice(0, 10)}T06:00:00`;

      const rows = await sbReq('GET',
        `checkins?select=id,timestamp,user_id,assigned_class_id,is_manual,booking_session_id,booking_service&attendance_pending=eq.false&timestamp=gte.${start}&timestamp=lt.${end}&order=timestamp.asc&limit=5000`
      );
      return rows || [];
    } catch(e) { console.warn('ReportAPI.checkinsInRange:', e.message); return []; }
  },
// Miembros de la organización actual con su membresía
async profilesWithMembership() {
  try {
    const rows = await sbReq(
      'GET',
      'members_admin?select=id,full_name,membership_channel,membership_subtype,membership_expires,is_active'
    );

    return rows || [];

  } catch(e) {
    console.warn(
      'ReportAPI.profilesWithMembership:',
      e.message
    );
    return [];
  }
},
  // Último check-in de cada atleta (para detectar inactivos)
  async lastCheckinPerUser() {
    try {
      // Traemos los check-ins de los últimos 120 días, ordenados
      const since = new Date();
      since.setDate(since.getDate() - 120);
      const rows = await sbReq('GET',
        `checkins?select=user_id,timestamp&user_id=not.is.null&timestamp=gte.${since.toISOString()}&order=timestamp.desc&limit=10000`
      );
      const last = {};
      (rows || []).forEach(r => {
        if (!last[r.user_id]) last[r.user_id] = r.timestamp; // el primero es el más reciente
      });
      return last;
    } catch(e) { console.warn('ReportAPI.lastCheckinPerUser:', e.message); return {}; }
  },
};

// ---- WOD API ----

// Normaliza sections para que el frontend siempre trabaje con:
// { crossfit:[...], hyrox:[...], strength:[...], ... }
// También recupera formatos legacy guardados como strings JSON o arrays.
function normalizeWodSections(value) {
  if (value == null) return {};

  if (typeof value === 'string') {
    try {
      return normalizeWodSections(JSON.parse(value));
    } catch (e) {
      console.warn('normalizeWodSections: invalid JSON string');
      return {};
    }
  }

  if (!Array.isArray(value) && typeof value === 'object') {
    return value;
  }

  if (Array.isArray(value)) {
    const merged = {};
    for (const item of value) {
      const normalized = normalizeWodSections(item);
      if (normalized && typeof normalized === 'object' && !Array.isArray(normalized)) {
        Object.assign(merged, normalized);
      }
    }
    return merged;
  }

  return {};
}

const WodAPI = {
  // data model: wod_days.sections = { crossfit:[...], hyrox:[...], ... }
  async getMonth(yearMonth) {
    const start = `${yearMonth}-01`;
    // Calcular primer día del mes siguiente sin desfase de timezone
    const [y, m] = yearMonth.split('-').map(Number);
    const nextY = m === 12 ? y + 1 : y;
    const nextM = m === 12 ? 1 : m + 1;
    const end = `${nextY}-${String(nextM).padStart(2, '0')}-01`;
    try {
      const rows = await sbReq('GET', `wod_days?select=*&date=gte.${start}&date=lt.${end}&order=date.asc`);
      const map = {};
      for (const row of rows || []) {
        map[row.date] = normalizeWodSections(row.sections);
      }
      return map;
    } catch (e) { console.warn('WodAPI.getMonth:', e.message); return {}; }
  },

  async saveDay(date, dayData) {
    try {
      const token = Auth.getToken();
      // sections es JSONB: mandamos el objeto, no un JSON.stringify interno.
      const body = {
        date,
        sections: normalizeWodSections(dayData),
        updated_at: new Date().toISOString()
      };
      const res = await fetch(`${SUPABASE_URL}/rest/v1/wod_days?on_conflict=organization_id,date`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        console.error('WodAPI.saveDay:', res.status, err);
        return false;
      }
      return true;
    } catch (e) { console.error('WodAPI.saveDay exception:', e.message); return false; }
  },

  async getHistory(limit = 60) {
    try {
      const rows = await sbReq('GET', `wod_days?select=*&order=date.desc&limit=${limit}`);
      return (rows || []).map(r => ({
        date: r.date,
        data: normalizeWodSections(r.sections)
      }));
    } catch (e) { console.warn('WodAPI.getHistory:', e.message); return []; }
  },
};

// Instagram inbox: read-only queries through the current user's JWT and Supabase RLS.
const InstagramCRMAPI = {
  async listConversations(limit = 100) {
    const target = Number.isSafeInteger(limit) && limit > 0 ? limit : 100;
    const rows = [];
    // Request small pages to respect the server row cap.
    while (rows.length < target) {
      const size = Math.min(100, target - rows.length);
      const page = await sbReq('GET', 'crm_instagram_conversations?select=*&order=last_message_at.desc.nullslast,id.asc&limit=' + size + '&offset=' + rows.length);
      if (!Array.isArray(page)) throw new Error('Respuesta de conversaciones inválida');
      rows.push(...page);
      if (page.length < size) break;
    }
    return [...new Map(rows.map(row => [row.id, row])).values()];
  },
  async listProfiles(conversationIds) {
    const token = Auth.getToken();
    if (!token) return [];
    const response = await fetch(SUPABASE_URL + '/functions/v1/instagram-profiles', {
      method: 'POST',
      headers: { apikey: SUPABASE_ANON, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversation_ids: conversationIds })
    });
    if (!response.ok) throw new Error('No se pudieron consultar los perfiles de Instagram.');
    const { profiles } = await response.json();
    return profiles;
  },
  async listMessages(conversationId) {
    return await sbReq('GET', 'crm_instagram_messages?select=*&conversation_id=eq.' + encodeURIComponent(conversationId) + '&order=instagram_timestamp.asc.nullslast&limit=200');
  },
  async sendImage(conversationId, file) {
    if (!file || file.type !== 'image/jpeg' || file.size > 5_000_000) throw new Error('Selecciona una imagen JPG de máximo 5 MB.');
    const token = Auth.getToken();
    if (!token) throw new Error('Inicia sesión para enviar imágenes.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[bytes.length-2] !== 0xff || bytes[bytes.length-1] !== 0xd9) throw new Error('Archivo JPG inválido.');
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    const response = await fetch(SUPABASE_URL + '/functions/v1/instagram-send', {
      method: 'POST',
      headers: { apikey: SUPABASE_ANON, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversation_id: conversationId, image_base64: btoa(binary) })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.sent) throw new Error(data.error === 'image_upload_failed' ? ('Falló Storage (HTTP ' + (data.storage_status || '?') + ', código ' + (data.storage_code || '—') + '). Verifica el bucket crm-instagram-outbound.') : data.error === 'meta_send_failed' ? ('Instagram rechazó la imagen (HTTP ' + (data.status || '?') + ', código ' + (data.meta_code ?? '?') + ', subcódigo ' + (data.meta_subcode ?? '—') + ').') : (data.error || 'No se pudo enviar la imagen'));
    return data;
  },
  async sendMessage(conversationId, text) {
    const token = Auth.getToken();
    if (!token) throw new Error('Inicia sesión para enviar mensajes.');
    const response = await fetch(SUPABASE_URL + '/functions/v1/instagram-send', {
      method: 'POST',
      headers: { apikey: SUPABASE_ANON, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversation_id: conversationId, text })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.sent) throw new Error(data.error === 'meta_send_failed' ? ('Instagram rechazó el envío (HTTP ' + (data.status || '?') + ', código ' + (data.meta_code ?? '?') + ', subcódigo ' + (data.meta_subcode ?? '—') + ').') : (data.error || 'No se pudo enviar el mensaje'));
    return data;
  }
};
