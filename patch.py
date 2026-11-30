import re
src=open('mockup-original.html',encoding='utf-8').read().replace('\r\n','\n')
def rep(old,new,count=1):
    global src
    n=src.count(old)
    assert n==count, (n,old[:80])
    src=src.replace(old,new)

# --- Экран входа: убраны быстрые кнопки и предзаполненные admin/admin (по решению пользователя) ---
rep('''placeholder="Введите логин" value="admin" onkeydown''','''placeholder="Введите логин" value="" onkeydown''')
rep('''placeholder="Введите пароль" value="admin" onkeydown''','''placeholder="Введите пароль" value="" onkeydown''')
rep('''    <div style="margin-top:10px;display:flex;flex-direction:column;gap:6px">
      <button type="button" class="btn btn-o" style="width:100%;padding:9px;font-size:13.5px" onclick="forceEnter('adm')">Войти как Администратор (admin / admin)</button>
      <button type="button" class="btn btn-o" style="width:100%;padding:9px;font-size:13.5px" onclick="forceEnter('stu')">Войти как Пользователь (пользователь / 123450)</button>
    </div>
''','''''')
# Портал скрыт до проверки сессии
rep('<div id="app" style="display:block">','<div id="app" style="display:none">')

# --- Удаление вопроса по одному (админ) во вкладке «Все вопросы» ---
rep('''          <button type="button" class="btn btn-o" style="padding:4px 9px;font-size:12.5px" onclick="resetPr()">Сбросить ответы</button>
''','''          <button type="button" class="btn btn-o" style="padding:4px 9px;font-size:12.5px" onclick="resetPr()">Сбросить ответы</button>
          <button type="button" class="btn btn-r adm" style="padding:4px 9px;font-size:12.5px" onclick="delCurQuestion()">Удалить вопрос</button>
''')
# --- Удаление всех вопросов теста ---
rep('''          <button type="button" class="btn btn-r" onclick="clrDb()">Очистить и сбросить текущий тест</button>
''','''          <button type="button" class="btn btn-r" onclick="clrDb()">Очистить и сбросить текущий тест</button>
          <button type="button" class="btn btn-r" onclick="delAllQuestions()">Удалить все вопросы теста</button>
''')

# --- Хранение: вместо localStorage — сервер ---
start=src.index('function safeGetStorage(key){')
end=src.index('function syncCurTestToQ(){')
src=src[:start]+'''// Данные загружаются с сервера после входа (см. applyState), localStorage не используется
var U = [];
var Q = [];
var F = cloneObj(DF);
var DTESTS = [{id:1, name:"Основной тест (Строительный контроль)", questions: cloneObj(DQ)}];
var TESTS = cloneObj(DTESTS);
var curTestId = TESTS[0].id;

'''+src[end:]
rep('''  if(!Array.isArray(t.questions) || !t.questions.length) t.questions = cloneObj(DQ);
  Q = t.questions;''','''  if(!Array.isArray(t.questions)) t.questions = [];
  Q = t.questions;''')
rep('var CU = U[0];','var CU = null;')
# normalizeUsers: логин/пароль админа задаются на сервере
rep('''    if(U[i] && U[i].r === 'adm'){
      U[i].l = 'admin';
      U[i].p = 'admin';
      hasAdm = true;
    }''','''    if(U[i] && U[i].r === 'adm'){
      hasAdm = true;
    }''')
rep('''  if(!hasAdm) U.unshift(cloneObj(DU[0]));
}
normalizeUsers();''','''}''')
rep('''  safeSetStorage('PORTAL_U_V15', JSON.stringify(U));
  safeSetStorage('PORTAL_Q_V15', JSON.stringify(Q));
  safeSetStorage('PORTAL_F_V15', JSON.stringify(F));
  safeSetStorage('PORTAL_TESTS_V16', JSON.stringify(TESTS));
  safeSetStorage('PORTAL_CUR_TEST_V16', String(curTestId));
''','''  queueSync();
''')
rep('''    if(el) el.textContent = 'Время: '+fmtDuration(CU.pTime);
    safeSetStorage('PORTAL_U_V15', JSON.stringify(U));''','''    if(el) el.textContent = 'Время: '+fmtDuration(CU.pTime);
    queueSync(15000);''')
rep('''    CU.eTime = (CU.eTime||0)+1;
    safeSetStorage('PORTAL_U_V15', JSON.stringify(U));''','''    CU.eTime = (CU.eTime||0)+1;
    queueSync(15000);''')

# --- Вход / выход через сервер ---
start=src.index('function forceEnter(role){')
end=src.index('function activateSession(userObj){')
src=src[:start]+'''function showAuth(msg){
  document.getElementById('app').style.display = 'none';
  document.getElementById('auth').style.display = 'flex';
  document.getElementById('a-err').textContent = msg || '';
}

function doLogin(){
  var errEl = document.getElementById('a-err');
  errEl.textContent = '';
  var u = String(document.getElementById('lu').value || '').trim().toLowerCase();
  var p = String(document.getElementById('lp').value || '').trim();
  if(!u) { errEl.textContent = 'Неверный логин или пароль'; return; }
  loginWith(u, p);
}

function loginWith(u, p){
  API.req('POST', '/api/login', {login:u, password:p}).then(applyState).catch(function(e){
    showAuth(e.message);
  });
}

function applyState(st){
  if(st && st.auth === false){ showAuth(st.error || ''); return; }
  TESTS = (Array.isArray(st.tests) && st.tests.length) ? st.tests : cloneObj(DTESTS);
  F = Array.isArray(st.folders) ? st.folders : cloneObj(DF);
  U = Array.isArray(st.users) ? st.users : [];
  normalizeUsers();
  var me = findById(U, st.me && st.me.id);
  if(!me){ showAuth('Ошибка загрузки данных пользователя'); return; }
  curTestId = Number(me.curTest) || TESTS[0].id;
  syncCurTestToQ();
  U.forEach(function(u){ if(u !== me) loadUserTestProgress(u); });
  lastSent = {p:'', t:JSON.stringify(TESTS), f:JSON.stringify(F)};
  document.getElementById('lp').value = '';
  activateSession(me);
}

// --- Синхронизация с сервером ---
var API = {
  req: function(method, url, body){
    var opt = {method:method, credentials:'same-origin', headers:{}};
    if(body !== undefined){ opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    return fetch(url, opt).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(j){
        if(!r.ok){ var e = new Error(j.error || ('Ошибка сервера ('+r.status+')')); e.status = r.status; throw e; }
        return j;
      });
    }, function(){ var e = new Error('Нет связи с сервером. Проверьте подключение к интернету'); e.status = 0; throw e; });
  }
};
var lastSent = {p:'', t:'', f:''}, syncTimer = null, syncDue = 0, syncBusy = false;
function progressPayload(){
  var keys = ['pIdx','pOk','pErr','pAns','pStarted','pTime','eOk','eErr','eSt','eStarted','eTime','testsProgress'];
  var o = {};
  for(var i=0;i<keys.length;i++) o[keys[i]] = CU[keys[i]];
  o.curTest = curTestId;
  return o;
}
function queueSync(delay){
  if(!CU) return;
  delay = (delay == null) ? 300 : delay;
  var due = Date.now() + delay;
  if(syncTimer && syncDue <= due) return;
  if(syncTimer) clearTimeout(syncTimer);
  syncDue = due;
  syncTimer = setTimeout(function(){ syncTimer = null; doSync(); }, delay);
}
function onSyncErr(e){
  if(e && (e.status === 401 || e.status === 403)){ CU = null; showAuth(e.message === 'Требуется вход' ? 'Сессия завершена, войдите снова' : e.message); return; }
  if(window.console) console.warn('Не удалось сохранить данные на сервере:', e && e.message);
  queueSync(5000);
}
function doSync(){
  if(!CU) return;
  if(syncBusy){ queueSync(500); return; }
  if(CU) saveUserTestProgress(CU);
  var jobs = [];
  var p = JSON.stringify(progressPayload());
  if(p !== lastSent.p){
    jobs.push(API.req('PUT','/api/me/progress', JSON.parse(p)).then(function(){ lastSent.p = p; }));
  }
  if(CU.r === 'adm'){
    var t = JSON.stringify(TESTS);
    if(t !== lastSent.t) jobs.push(API.req('PUT','/api/admin/tests', {tests:TESTS}).then(function(){ lastSent.t = t; }));
    var f = JSON.stringify(F);
    if(f !== lastSent.f) jobs.push(API.req('PUT','/api/admin/folders', {folders:F}).then(function(){ lastSent.f = f; }));
  }
  if(!jobs.length) return;
  syncBusy = true;
  Promise.all(jobs).then(function(){ syncBusy = false; }, function(e){ syncBusy = false; onSyncErr(e); });
}
function flushOnHide(){
  if(!CU) return;
  saveUserTestProgress(CU);
  var p = JSON.stringify(progressPayload());
  if(p !== lastSent.p && navigator.sendBeacon){
    if(navigator.sendBeacon('/api/me/progress', new Blob([p], {type:'application/json'}))) lastSent.p = p;
  }
}
document.addEventListener('visibilitychange', function(){ if(document.visibilityState === 'hidden') flushOnHide(); });
window.addEventListener('pagehide', flushOnHide);

function refreshUsers(){
  if(!CU || CU.r !== 'adm') return;
  API.req('GET','/api/admin/users').then(function(j){
    var list = Array.isArray(j.users) ? j.users : [];
    U = list.map(function(u){ return u.id === CU.id ? CU : u; });
    normalizeUsers();
    U.forEach(function(u){ if(u !== CU) loadUserTestProgress(u); });
    if(curTab === 'us') rUs();
  }).catch(onSyncErr);
}

'''+src[end:]

rep('''function logout(){
  sv();
  document.getElementById('app').style.display = 'none';
  document.getElementById('auth').style.display = 'flex';
}''','''function logout(){
  sv();
  if(syncTimer){ clearTimeout(syncTimer); syncTimer = null; }
  doSync();
  var done = function(){ location.reload(); };
  setTimeout(function(){
    API.req('POST','/api/logout').then(done, done);
  }, 400);
}''')
rep('''  if(k==='us' && CU && CU.r==='adm') rUs();
}''','''  if(k==='us' && CU && CU.r==='adm'){ rUs(); refreshUsers(); }
}''')

# --- Файлы материалов загружаются на сервер ---
rep('''  if(fi){ var r = new FileReader(); r.onload = function(e){fin(e.target.result,fi.name);}; r.readAsDataURL(fi); }''',
'''  if(fi){
    fetch('/api/admin/files?name='+encodeURIComponent(fi.name), {method:'POST', credentials:'same-origin', headers:{'Content-Type': fi.type || 'application/octet-stream'}, body: fi})
      .then(function(r){ return r.json().catch(function(){return {};}).then(function(j){ if(!r.ok) throw new Error(j.error || 'Ошибка загрузки файла'); fin(j.url, fi.name); }); })
      .catch(function(e){ alert('Не удалось загрузить файл: '+e.message); });
  }''')

# --- Пустой тест (после «Удалить все вопросы») ---
rep('''function initPr(){
  if(!Array.isArray(Q) || !Q.length) Q = cloneObj(DQ);''','''function initPr(){
  if(!Array.isArray(Q)) Q = [];''')
rep('''function ldPr(){
  var x = PL[PI]; if(!x) return;''','''function ldPr(){
  var x = PL[PI];
  if(!x){
    document.getElementById('p-inf').textContent = 'Вопрос 0 из 0';
    document.getElementById('p-stat').innerHTML = '';
    document.getElementById('p-q').textContent = 'В текущем тесте нет вопросов.';
    document.getElementById('p-o').innerHTML = '';
    document.getElementById('p-l').style.display = 'none';
    document.getElementById('p-sub').style.display = 'none';
    document.getElementById('p-ret').style.display = 'none';
    document.getElementById('p-prev').disabled = true;
    var db0 = document.getElementById('p-done-msg'); if(db0) db0.style.display = 'none';
    renderPrNavGrid();
    return;
  }''')
rep('''function stEx(){
''','''function stEx(){
  if(!Q.length) return alert('В текущем тесте нет вопросов');
''')

# --- Ученики: добавление/удаление/изменение через сервер ---
rep('''  if(!n||!l) return alert('Заполните поля ФИО и Логин');
  U.push({
    id:Date.now(),n:n,l:l,
    p:document.getElementById('up').value.trim(),
    m:document.getElementById('um').value.trim(),
    d:document.getElementById('ud').value,
    b:Number(document.getElementById('ub').value)||DEFAULT_PASS_THRESHOLD,
    r:'stu',
    pIdx:0,pOk:0,pErr:0,pAns:{},pStarted:false,pTime:0,
    eOk:0,eErr:0,eSt:'Не сдавал',eStarted:false,eTime:0,
    testsProgress:{}
  });
  sv(); rUs();
}''','''  if(!n||!l) return alert('Заполните поля ФИО и Логин');
  API.req('POST','/api/admin/users',{
    n:n,l:l,
    p:document.getElementById('up').value.trim(),
    m:document.getElementById('um').value.trim(),
    d:document.getElementById('ud').value,
    b:Number(document.getElementById('ub').value)||DEFAULT_PASS_THRESHOLD
  }).then(function(j){
    U.push(j.user); normalizeUsers(); loadUserTestProgress(j.user);
    sv(); rUs();
  }).catch(function(e){ alert(e.message); });
}''')
rep('''function delUser(id){
  U = U.filter(function(x){return x.id!==id;});
  sv(); rUs();
}
function updU(id,k,v){
  var u = findById(U, id);
  if(u){
    u[k] = v; sv(); rUs();
    if(CU && CU.id===id) updAccessBanners();
  }
}''','''function delUser(id){
  API.req('DELETE','/api/admin/users/'+id).then(function(){
    U = U.filter(function(x){return x.id!==id;});
    sv(); rUs();
  }).catch(function(e){ alert(e.message); });
}
function updU(id,k,v){
  var u = findById(U, id);
  if(u){
    u[k] = v; sv(); rUs();
    if(CU && CU.id===id) updAccessBanners();
    var body = {}; body[k] = v;
    API.req('PATCH','/api/admin/users/'+id, body).catch(function(e){ alert(e.message); refreshUsers(); });
  }
}''')

# --- Сброс прогресса всех учеников по тесту на сервере (замена/сброс вопросов) ---
rep('''  var t = findById(TESTS, curTestId);
  if(t) t.questions = Q;
  sv(); initPr(); updAccessBanners();
  document.getElementById('db-m').textContent = 'Загрузка завершена успешно.''','''  var t = findById(TESTS, curTestId);
  if(t) t.questions = Q;
  if(mode !== 'append') API.req('POST','/api/admin/tests/'+curTestId+'/reset-progress').catch(onSyncErr);
  sv(); initPr(); updAccessBanners();
  document.getElementById('db-m').textContent = 'Загрузка завершена успешно.''')
rep('''    sv(); initPr(); updAccessBanners();
    document.getElementById('db-m').textContent = 'Вопросы текущего теста возвращены''','''    API.req('POST','/api/admin/tests/'+curTestId+'/reset-progress').catch(onSyncErr);
    sv(); initPr(); updAccessBanners();
    document.getElementById('db-m').textContent = 'Вопросы текущего теста возвращены''')

# --- Новые функции удаления вопросов + запуск ---
rep('''initManualQuestionForm();
forceEnter('adm');
</script>''','''function delCurQuestion(){
  if(!CU || CU.r !== 'adm' || !PL[PI]) return;
  if(!confirm('Удалить вопрос №'+(PI+1)+' из текущего теста?')) return;
  var idx = PI, tid = curTestId;
  API.req('POST','/api/admin/tests/'+tid+'/remove-question', {index:idx}).then(function(j){
    var t = findById(TESTS, tid);
    if(t && Array.isArray(j.questions)) t.questions = j.questions;
    syncCurTestToQ();
    lastSent.t = JSON.stringify(TESTS);
    shiftAns(CU, idx);
    if(CU.pIdx >= Q.length) CU.pIdx = Math.max(0, Q.length-1);
    sv(); initPr(); updAccessBanners();
  }).catch(function(e){ alert(e.message); });
}
function shiftAns(u, idx){
  var na = {};
  for(var k in (u.pAns||{})){
    var i = Number(k);
    if(i < idx) na[i] = u.pAns[k]; else if(i > idx) na[i-1] = u.pAns[k];
  }
  u.pAns = na;
  saveUserTestProgress(u);
}
function delAllQuestions(){
  if(!confirm('Удалить ВСЕ вопросы текущего теста? Действие необратимо.')) return;
  Q = [];
  var t = findById(TESTS, curTestId);
  if(t) t.questions = Q;
  U.forEach(function(u){
    u.pIdx=0; u.pAns={}; u.pOk=0; u.pErr=0;
    if(u.testsProgress) u.testsProgress[curTestId] = {pIdx:0,pOk:0,pErr:0,pAns:{}};
  });
  API.req('POST','/api/admin/tests/'+curTestId+'/reset-progress').catch(onSyncErr);
  sv(); initPr(); updAccessBanners();
  document.getElementById('db-m').textContent = 'Все вопросы текущего теста удалены';
}

initManualQuestionForm();
(function boot(){
  API.req('GET','/api/state').then(applyState).catch(function(e){
    showAuth(e.status === 401 ? '' : e.message);
  });
})();
</script>''')
open('public/index.html','w',encoding='utf-8').write(src)
print('ok', len(src))
