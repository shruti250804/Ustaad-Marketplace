/* Ustaad Marketplace – browser app shared by the Customer (8080) and Provider (8081) builds.
 * The role is chosen by index.html (window.USTAAD_ROLE). Administrators may sign in to either app.
 * No build step: plain JavaScript talking to the REST API. */
(() => {
  'use strict';
  const ROLE = window.USTAAD_ROLE;
  const ADMIN_PORTAL = ROLE === 'ADMIN';
  const host = location.hostname || '127.0.0.1';
  const API =
    (window.USTAAD_API_BASE ||
      `${location.protocol === 'https:' ? 'https:' : 'http:'}//${host}:4000`) + '/api/v1';

  /* ---------- storage / state ---------- */
  const store = {
    get(k) { try { return (ADMIN_PORTAL ? sessionStorage : localStorage).getItem(k) || ''; } catch { return ''; } },
    set(k, v) { try { (ADMIN_PORTAL ? sessionStorage : localStorage).setItem(k, v); } catch { /* private mode */ } },
    del(k) { try { (ADMIN_PORTAL ? sessionStorage : localStorage).removeItem(k); } catch { /* ignore */ } },
  };
  let access = store.get('access');
  let refresh = store.get('refresh');
  let lang = ['en','hi','pa','bn','mr','ta','te','gu','kn','ml','or','ur'].includes(store.get('lang')) ? store.get('lang') : 'en';
  const identityPath = () => ROLE==='PROVIDER'?'/account/provider-identity':'/account/identity';
  const identityAdminPath = tab => tab==='provideridentity'?'/admin/provider-identity':'/admin/customer-identity';
  let user = null;
  let unread = 0;
  let timers = [];
  let ctx = { results: [], address: '', provider: null };
  let globalPoll = null;
  let registrationChallenge = null, accountChallenge = null, bookingFilter = 'ALL';
  const evidenceUrls = new Set();
  const clearEvidence = () => { for (const url of evidenceUrls) URL.revokeObjectURL(url); evidenceUrls.clear(); };
  const normalizePhone = (v) => { const n = String(v).trim().replace(/[\s-]/g,''); return /^\d{10}$/.test(n) ? '+91'+n : n; };
  const imageData = async (file) => {
    if (!file || !file.size || file.size > 2000000 || !['image/jpeg','image/png'].includes(file.type)) throw Error('Choose a JPEG or PNG image under 2 MB.');
    return {mime:file.type,base64:await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(Error('Unable to read image'));reader.readAsDataURL(file);})};
  };

  const $ = (s) => document.querySelector(s);
  const tr = (en, hi) => en; // localized at rendering, preserving canonical values and form state
  const localize = root => window.UstaadLocale.apply(root,lang);
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const money = (n) => '₹' + Number(n ?? 0).toLocaleString('en-IN',{minimumFractionDigits:Number(n)%1?2:0,maximumFractionDigits:2});
  const when = (d) =>
    new Date(d).toLocaleString(lang+'-IN', { dateStyle: 'medium', timeStyle: 'short' });
  const fd = (form) => Object.fromEntries(new FormData(form).entries());
  const every = (ms, fn) => timers.push(setInterval(() => fn().catch(() => {}), ms));
  const clearTimers = () => { timers.forEach(clearInterval); timers = []; };

  const STATUS = {
    PENDING: ['Waiting for provider', 'प्रदाता की प्रतीक्षा', 'warn'],
    ACCEPTED: ['Accepted – confirm to proceed', 'स्वीकृत – पुष्टि करें', 'info'],
    CONFIRMED: ['Confirmed', 'पुष्टि हो गई', 'info'],
    PROVIDER_ON_THE_WAY: ['Provider on the way', 'प्रदाता रास्ते में', 'info'],
    IN_PROGRESS: ['Work in progress', 'काम जारी', 'info'],
    AWAITING_CUSTOMER_CONFIRMATION: ['Awaiting completion OTP', 'पूर्णता OTP की प्रतीक्षा', 'warn'],
    COMPLETED: ['Completed', 'पूर्ण', 'ok'],
    REVIEWED: ['Completed & reviewed', 'पूर्ण और समीक्षित', 'ok'],
    REJECTED: ['Rejected', 'अस्वीकृत', 'bad'],
    CANCELLED_BY_CUSTOMER: ['Cancelled by customer', 'ग्राहक द्वारा रद्द', 'bad'],
    CANCELLED_BY_PROVIDER: ['Cancelled by provider', 'प्रदाता द्वारा रद्द', 'bad'],
    NO_SHOW: ['Provider did not arrive', 'प्रदाता नहीं आया', 'bad'],
    DISPUTED: ['Under dispute', 'विवाद में', 'bad'],
  };
  const statusPill = (s) => {
    const x = STATUS[s] || [s, s, 'info'];
    return `<span class="pill ${x[2]}">${esc(tr(x[0], x[1]))}</span>`;
  };
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const DAYS_HI = ['रवि', 'सोम', 'मंगल', 'बुध', 'गुरु', 'शुक्र', 'शनि'];
  const dayName = (i) => (lang === 'hi' ? DAYS_HI[i] : lang==='pa'?['ਐਤ','ਸੋਮ','ਮੰਗਲ','ਬੁੱਧ','ਵੀਰ','ਸ਼ੁੱਕਰ','ਸ਼ਨੀ'][i]:DAYS[i]);

  /* ---------- networking with automatic token refresh ---------- */
  function setTokens(a, r) {
    access = a || '';
    refresh = r || '';
    a ? store.set('access', a) : store.del('access');
    r ? store.set('refresh', r) : store.del('refresh');
  }
  function raw(path, o = {}) {
    const headers = {};
    if (o.body !== undefined) headers['content-type'] = 'application/json';
    if (access) headers.authorization = 'Bearer ' + access;
    return fetch(API + path, {
      method: o.method || 'GET',
      headers,
      body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
    });
  }
  let refreshing = null;
  function refreshTokens() {
    if (!refresh) return Promise.resolve(false);
    if (!refreshing) {
      refreshing = (async () => {
        try {
          const r = await fetch(API + '/auth/refresh', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ refreshToken: refresh }),
          });
          if (!r.ok) return false;
          const d = await r.json();
          setTokens(d.accessToken, d.refreshToken);
          return true;
        } catch {
          return false;
        } finally {
          refreshing = null;
        }
      })();
    }
    return refreshing;
  }
  async function api(path, o = {}) {
    let r;
    try {
      r = await raw(path, o);
    } catch {
      throw Error(tr('Cannot reach the server. Is the backend running?', 'सर्वर से संपर्क नहीं हो पा रहा।'));
    }
    if (r.status === 401 && !path.startsWith('/auth/') && refresh) {
      if (await refreshTokens()) r = await raw(path, o);
      else {
        expire();
        throw Error(tr('Session expired. Please sign in again.', 'सत्र समाप्त। फिर से साइन इन करें।'));
      }
    }
    let d;
    try { d = await r.json(); } catch { /* 204 / empty */ }
    if (!r.ok) throw Error(d?.error?.message || d?.message || `Request failed (${r.status})`);
    return d;
  }
  function expire() {
    setTokens('', '');
    user = null;
    stopGlobalPoll();
    authView(tr('Session expired. Please sign in again.', 'सत्र समाप्त। फिर से साइन इन करें।'));
  }

  /* ---------- shell ---------- */
  function toast(msg, kind = 'ok') {
    // The toast lives outside #app so it survives view re-renders.
    let t = $('#toast');
    if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
    t.textContent = window.UstaadLocale.translate(msg,lang);
    t.className = 'toast ' + kind;
    t.hidden = false;
    clearTimeout(toast.h);
    toast.h = setTimeout(() => { t.hidden = true; }, kind === 'err' ? 6000 : 2800);
  }
  const roleName = () =>
    ADMIN_PORTAL ? 'Administrator' : ROLE === 'CUSTOMER' ? tr('Customer', 'ग्राहक') : tr('Provider', 'प्रदाता');
  function layout(body, back) {
    clearTimers(); clearEvidence(); resetCamera();
    $('#app').innerHTML = `
      <header class="top">
        <button class="brand" data-act="home" aria-label="Ustaad home"><span class="brand-mark">u<span>.</span></span><span>ustaad<small>${user?.role === 'ADMIN' ? 'Admin' : esc(roleName())}</small></span></button>
        
        <span class="grow">${user ? esc(user.name) : ''}</span>
        ${user?.role==='ADMIN'?'<button class="ghost" data-act="payments">Payment records</button><button class="ghost" data-act="launchadmin">Trust & operations</button>':''}
        ${user ? `<button class="ghost" data-act="notifications" title="${tr('Notifications', 'सूचनाएँ')}">${icon('bell')}<span class="bell-label">Notifications</span><i class="badge" id="bell" ${unread ? '' : 'hidden'}>${unread}</i></button>` : ''}
        <label class="language-control"><span aria-hidden="true">◎</span><select id="language-select" aria-label="Interface language"><option value="en" ${lang==='en'?'selected':''}>English</option><option value="hi" ${lang==='hi'?'selected':''}>हिन्दी</option><option value="pa" ${lang==='pa'?'selected':''}>ਪੰਜਾਬੀ</option><option value="bn" ${lang==='bn'?'selected':''}>বাংলা (beta)</option><option value="mr" ${lang==='mr'?'selected':''}>मराठी (beta)</option><option value="ta" ${lang==='ta'?'selected':''}>தமிழ் (beta)</option><option value="te" ${lang==='te'?'selected':''}>తెలుగు (beta)</option><option value="gu" ${lang==='gu'?'selected':''}>ગુજરાતી (beta)</option><option value="kn" ${lang==='kn'?'selected':''}>ಕನ್ನಡ (beta)</option><option value="ml" ${lang==='ml'?'selected':''}>മലയാളം (beta)</option><option value="or" ${lang==='or'?'selected':''}>ଓଡ଼ିଆ (beta)</option><option value="ur" ${lang==='ur'?'selected':''}>اردو (beta)</option></select></label>
        ${user ? `<button class="ghost" data-act="logout">${tr('Sign out', 'साइन आउट')}</button>` : ''}
      </header>
      ${user && user.role !== 'ADMIN'?`<aside class="sidebar"><div class="sidebar-caption">Workspace</div><nav class="main-nav" aria-label="Main navigation">${navLink('home','Overview')}${ROLE==='CUSTOMER'?navLink('search','Explore services'):navLink('services','My services')}${navLink('bookings','Bookings')}${ROLE==='CUSTOMER'?navLink('saved','Saved professionals'):navLink('availability','Working hours')}${navLink('payments','Payments')}${navLink('identity','Identity review')}${navLink('safety','Safety centre')}${navLink('privacy','Privacy centre')}${navLink('externalidentity','External identity checks')}${ROLE==='PROVIDER'?navLink('background','Background verification')+navLink('settlements','Settlements'):''}${navLink('profile','Account')}</nav><div class="sidebar-foot"><span class="account-avatar">${esc(user.name?.slice(0,1)||'U')}</span><div><b>${esc(user.name)}</b><small>${esc(roleName())} account</small></div></div></aside>`:''}
      <main class="shell ${user ? (user.role!=='ADMIN'?'workspace-shell':'') : 'public-shell'}">${back ? `<button class="alt back" data-act="${back}">← <span>${tr('Back', 'वापस')}</span></button>` : ''}${body}</main>`;
    localize($('#app'));
    window.scrollTo(0, 0);
  }
  const loading = (back) => layout(`<p class="muted">${tr('Loading…', 'लोड हो रहा है…')}</p>`, back);
  async function show(fn, back) {
    try {
      await fn();
    } catch (e) {
      if (!user) return;
      layout(`<div class="card"><p class="error">${esc(e.message || e)}</p><button data-act="home">${tr('Home', 'होम')}</button></div>`, back);
    }
  }
  function setBell() {
    const b = $('#bell');
    if (!b) return;
    b.textContent = unread;
    b.hidden = !unread;
  }
  async function pollUnread() {
    if (!user) return;
    const rows = await api('/account/notifications');
    unread = rows.filter((n) => !n.readAt).length;
    setBell();
  }
  function startGlobalPoll() {
    stopGlobalPoll();
    pollUnread().catch(() => {});
    globalPoll = setInterval(() => pollUnread().catch(() => {}), 30000);
  }
  function stopGlobalPoll() { clearInterval(globalPoll); globalPoll = null; }

  // Marketplace additions. All amounts and paid states come from the server.
  const icons={safety:'<path d="M12 3 4 6v6c0 5 3 8 8 10 5-2 8-5 8-10V6z"/><path d="M12 8v5m0 3h.01"/>',privacy:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',settlements:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18m-14 5h4"/>',identity:'<path d="M12 3 4 6v6c0 5 3 8 8 10 5-2 8-5 8-10V6z"/><path d="m8 12 3 3 5-6"/>',availability:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/>',home:'<path d="M3 10 12 3l9 7v10H3z"/><path d="M9 20v-7h6v7"/>',search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',bookings:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 11h18"/>',saved:'<path d="M6 3h12v18l-6-4-6 4z"/>',payments:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18m-14 5h4"/>',profile:'<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',services:'<path d="m14 6 4 4M3 21l7-7m2-9 3-3 6 6-3 3-3-1-4 4-3-3 4-4z"/>',Electrician:'<path d="m13 2-9 12h7l-1 8 10-12h-7z"/>',Plumber:'<path d="M4 4h11v5h5v5h-5v5H9v-8H4z"/>',Carpenter:'<path d="m4 20 9-9m-4-4 4-4 8 8-4 4z"/>',Cleaning:'<path d="m15 3-5 10m-3-1 6 3-3 6H2zM17 12v4m-2-2h4"/>',bell:'<path d="M5 17h14l-2-3V9a5 5 0 0 0-10 0v5zm5 3h4"/>',check:'<path d="m5 12 4 4 10-10"/>'};
  const icon=(name)=>`<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]||icons.home}</svg>`;
  let currentNav='home';
  const navLink=(act,label)=>`<button class="nav-link ${currentNav===act?'current':''}" data-act="${act}" ${currentNav===act?'aria-current="page"':''}>${icon(act)}<span>${label}</span></button>`;
  const paidLabel=(p)=>p?({PENDING:'Awaiting payment',PAID:'Paid',REFUNDED:'Refunded',PARTIALLY_REFUNDED:'Partially refunded'}[p.status]||p.status):'Not paid';
  const modeLabel=(m)=>({DEMO:'Demo · no money transferred',RAZORPAY_TEST:'Razorpay test mode · no real money',RAZORPAY_LIVE:'Razorpay',DISABLED:'Online payment unavailable'}[m]||'');
  function paymentCard(b,info){
    const p=info.payment, id=esc(b.id), status=paidLabel(p);
    if(b.finalAmount==null)return '';
    const allowed=info.payable && (!p||p.status==='PENDING') && user.role==='CUSTOMER' && info.mode!=='DISABLED' && (!p||p.mode===info.mode);
    return `<section class="card payment-panel"><div class="row between"><div><div class="eyebrow">BILLING</div><h2>Service payment</h2></div><span class="pill ${p?.status==='PAID'?'ok':'info'}">${esc(Number(b.finalAmount)===0?'No charge':status)}</span></div><div class="bill-total"><span>Final service amount</span><strong>${money(b.finalAmount)}</strong></div>${p?.refundedPaise?`<p>Refunded: ${money(p.refundedPaise/100)}</p>`:''}<p class="muted">${esc(modeLabel(p?.mode||info.mode))}${user.role==='PROVIDER'?' · collection record only, not a payout balance':''}</p>${!info.payable&&!p&&Number(b.finalAmount)>0?'<p class="muted">Payment becomes available after service completion.</p>':''}<div class="row actions">${allowed?`<button data-act="pay" data-id="${id}">${info.mode==='DEMO'?'Simulate payment':'Pay securely'} · ${money(b.finalAmount)}</button>`:''}${p&&p.mode.startsWith('RAZORPAY')?`<button class="alt" data-act="reconcile" data-id="${id}">Refresh payment status</button>`:''}${p&&p.status!=='PENDING'?`<button class="alt" data-act="receipt" data-id="${id}">Download receipt</button>`:''}</div><p class="muted fineprint">Need a refund or payment assistance? Raise a complaint on this booking. Refunds are processed by the merchant, not automatically.</p></section>`;
  }
  async function paymentsView(){
    currentNav='payments';loading('home');await show(async()=>{
      const rows=await api('/payments');
      const sum=rows.filter(p=>p.mode==='RAZORPAY_LIVE'&&p.status!=='PENDING').reduce((a,p)=>a+(p.amountPaise-p.refundedPaise),0);
      layout(`<section class="dash-heading"><div><div class="eyebrow">ACCOUNT / BILLING</div><h1>${user.role==='PROVIDER'?'Payment records':'Payments'}</h1><p class="muted">Track charges, refunds and payment receipts in one place.</p></div></section><div class="metric-grid">${metric(user.role==='PROVIDER'?'Online collections':'Live online payments',money(sum/100),'Net of recorded refunds; latest 100 records')}${metric('Payment records',rows.length)}${metric('Awaiting payment',rows.filter(p=>p.status==='PENDING').length)}</div><p class="muted">${user.role==='PROVIDER'?'Collections are not bank settlements or available payouts. ':' '}Demo and test transactions never count toward live totals.</p><section class="card payment-list"><h2>Transaction history</h2>${rows.length?rows.map(p=>`<div class="transaction"><div class="transaction-icon">${icon('payments')}</div><div class="transaction-main"><b>${esc(p.booking?.service?.name||'Service')}</b><p class="muted">${when(p.paidAt||p.createdAt)} · ${esc(modeLabel(p.mode))}</p><span class="pill ${p.status==='PAID'?'ok':'info'}">${esc(paidLabel(p))}</span></div><div><b>${money(p.amountPaise/100)}</b>${p.refundedPaise?`<p class="muted">Refund ${money(p.refundedPaise/100)}</p>`:''}</div><div class="row"><button class="alt" data-act="booking" data-id="${esc(p.bookingId)}">Open</button>${p.status!=='PENDING'?`<button class="alt" data-act="receipt" data-id="${esc(p.bookingId)}">Receipt</button>`:''}</div></div>`).join(''):'<div class="empty-state">'+icon('payments')+'<h3>No transactions yet</h3><p class="muted">Payment records appear when checkout is initiated.</p></div>'}</section>`,'home');
    },'home');
  }
  async function savedView(){
    currentNav='saved';loading('home');await show(async()=>{const rows=await api('/marketplace/saved');layout(`<section class="dash-heading"><div><div class="eyebrow">YOUR SHORTLIST</div><h1>Saved professionals</h1><p class="muted">Keep trusted people within easy reach.</p></div><button data-act="search">Explore services</button></section>${rows.length?rows.map(({provider:p})=>`<div class="card row between"><div><h3>${esc(p.user.name)}</h3><p class="muted">${esc(p.title||'Professional')} · ${esc(p.city||'')}</p><p>${esc((p.services||[]).map(s=>s.service.name).join(', '))}</p></div><div class="row">${p.identityStatus==='APPROVED'&&p.approvedAt&&!p.listingPaused&&p.user.status==='ACTIVE'?`<button data-act="provider" data-id="${esc(p.id)}">View profile</button>`:'<span class="pill warn">Unavailable</span>'}<button class="alt" data-act="unsave" data-id="${esc(p.id)}">Remove</button></div></div>`).join(''):'<div class="card empty-state">'+icon('saved')+'<h3>Your shortlist is empty</h3><p class="muted">Save professionals from their profiles or search results.</p><button data-act="search">Find professionals</button></div>'}`,'home');},'home');
  }
  function downloadFile(name,content,type){const url=URL.createObjectURL(new Blob([content],{type}));const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),2000);}
  let razorpayLoading, checkoutOpen=false;
  function loadRazorpay(){if(window.Razorpay)return Promise.resolve();if(!razorpayLoading)razorpayLoading=new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='https://checkout.razorpay.com/v1/checkout.js';script.onload=()=>window.Razorpay?resolve():reject(Error('Checkout unavailable'));script.onerror=()=>reject(Error('Could not load secure checkout'));document.head.append(script);}).catch(e=>{razorpayLoading=null;throw e;});return razorpayLoading;}
  async function payBooking(id){
    const {payment:p,keyId}=await api('/payments/'+encodeURIComponent(id)+'/order',{method:'POST'});
    if(p.status!=='PENDING'){toast('Payment already recorded');return bookingView(id);}
    if(p.mode==='DEMO'){
      if(!confirm('Simulate this payment? No actual money will be transferred.'))return bookingView(id);
      await api('/payments/'+encodeURIComponent(id)+'/demo-complete',{method:'POST'});toast('Demo payment recorded — no real money transferred');return bookingView(id);
    }
    if(checkoutOpen)return;
    await loadRazorpay();
    if(checkoutOpen)return;
    checkoutOpen=true;
    const checkout=new window.Razorpay({key:keyId,amount:p.amountPaise,currency:p.currency,order_id:p.gatewayOrderId,name:'Ustaad',description:'Service payment',theme:{color:'#176653'},handler:async response=>{checkoutOpen=false;try{await api('/payments/'+encodeURIComponent(id)+'/verify',{method:'POST',body:response});toast('Payment verified');}catch(e){toast('Payment not yet confirmed. Refresh payment status before retrying.','err');}await bookingView(id);},modal:{ondismiss:()=>{checkoutOpen=false;bookingView(id);}}});
    checkout.on('payment.failed',()=>toast('Payment was not confirmed. Refresh payment status before retrying.','err'));try{checkout.open();}catch(e){checkoutOpen=false;throw e;}
  }
  async function receiptDownload(id){
    const [{payment:p},b]=await Promise.all([api('/payments/'+encodeURIComponent(id)),api('/bookings/'+encodeURIComponent(id))]);
    if(!p||p.status==='PENDING')throw Error('No confirmed payment receipt available');
    const title=p.mode==='RAZORPAY_LIVE'?'Payment receipt':'TEST / DEMO receipt – no real funds';
    const doc=`<!doctype html><html lang="en"><meta charset="utf-8"><title>${esc(title)}</title><style>body{font:16px system-ui;max-width:650px;margin:60px auto;color:#182520}h1{font-size:34px}dt{color:#596560}dd{margin:0 0 12px}hr{border:0;border-top:1px solid #ddd}strong{font-size:25px}</style><h1>Ustaad</h1><h2>${esc(title)}</h2><hr><dl>${[['Receipt reference',p.id],['Booking',b.id],['Service',b.service?.name],['Customer',b.customer?.user?.name],['Professional',b.provider?.user?.name],['Payment status',paidLabel(p)],['Mode',modeLabel(p.mode)],['Recorded at',when(p.paidAt||p.createdAt)],['Payment reference',p.gatewayPaymentId],['Amount',money(p.amountPaise/100)],['Refunded',money(p.refundedPaise/100)]].map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl><hr><p>This is a payment record, not a GST tax invoice or proof of provider settlement. Open in a browser and print to save as PDF.</p></html>`;
    downloadFile('ustaad-receipt-'+id.slice(0,8)+'.html',doc,'text/html;charset=utf-8');
  }
  async function calendarDownload(id){const b=await api('/bookings/'+encodeURIComponent(id));if(!['CONFIRMED','PROVIDER_ON_THE_WAY','IN_PROGRESS'].includes(b.status))throw Error('Calendar export is available for confirmed appointments');const stamp=d=>new Date(d).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z/,'Z');const safe=v=>String(v||'').replace(/\\/g,'\\\\').replace(/\r?\n/g,'\\n').replace(/[,;]/g,m=>'\\'+m);downloadFile('ustaad-appointment.ics',['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Ustaad//Bookings//EN','BEGIN:VEVENT','UID:'+b.id+'@ustaad.local','DTSTAMP:'+stamp(Date.now()),'DTSTART:'+stamp(b.preferredAt),'DTEND:'+stamp(new Date(b.preferredAt).getTime()+3600000),'SUMMARY:'+safe(b.service?.name||'Ustaad booking'),'LOCATION:'+safe(b.addressText),'END:VEVENT','END:VCALENDAR',''].join('\r\n'),'text/calendar;charset=utf-8');}

  /* ---------- authentication ---------- */
  function authView(msg = '', mode = 'login') {
    user = null; registrationChallenge = null; currentNav='home';
    if(ADMIN_PORTAL) {
      layout(`<section class="admin-login card narrow"><div class="admin-login-icon">${icon('identity')}</div><h1>Administration</h1><p class="muted">Review identity requests, manage marketplace safety and monitor operations.</p>${msg? `<p class="error" role="alert">${esc(msg)}</p>`:''}<form data-submit="login" class="auth-form"><label>Email address<input name="email" type="email" autocomplete="username" required></label><label>Password<input name="password" type="password" autocomplete="current-password" required></label><button type="submit" class="wide">Sign in</button></form><p class="muted fineprint">Restricted to authorized reviewers. No registration on this portal.</p></section>`);
      return;
    }
    const customer = ROLE === 'CUSTOMER';
    layout(`
      <section class="auth-layout">
        <aside class="auth-story">
          <div class="eyebrow"><span class="dot"></span> ${customer ? 'HOME SERVICES, MADE PERSONAL' : 'THE INDEPENDENT PROFESSIONAL NETWORK'}</div>
          <h1>${customer ? 'Home services,<br>made simple.' : 'Good work starts<br>here.'}</h1>
          <p>${customer ? 'Find reliable local professionals for the everyday things that keep your home running.' : 'Find local jobs, manage your time and build a reputation for the work you do best.'}</p>
          <div class="story-art" aria-hidden="true"><div class="story-sample"><div class="sample-top"><span class="sample-icon">${icon(customer?'services':'bookings')}</span><div><b>${customer?'Home repair':'Your next appointment'}</b><small>${customer?'Find a local professional':'Manage jobs in one place'}</small></div></div><div class="sample-line"></div><div class="sample-bottom"><span>${icon('check')} Mobile verified</span><span>${icon('check')} ${customer?'Track your booking':'Track your payments'}</span></div></div></div>
          <div class="story-foot"><span>LOCAL PROFESSIONALS</span><span>BOOK WITH CONFIDENCE</span></div>
        </aside>
        <div class="auth-panel">
          <div class="eyebrow">${customer ? 'CUSTOMER PORTAL' : 'PARTNER PORTAL'}</div>
          <h2>${mode === 'login' ? tr('Welcome back', 'फिर से स्वागत है') : tr('Create your account', 'अपना खाता बनाएँ')}</h2>
          <p class="muted">${mode==='login'?'Sign in to continue to your workspace.':'Start with your details, then confirm your mobile number.'}</p>
          ${msg ? `<p class="error" role="alert">${esc(msg)}</p>` : ''}
          <div class="auth-tabs"><button class="${mode==='login'?'selected':''}" data-act="authmode" data-mode="login">Sign in</button><button class="${mode==='register'?'selected':''}" data-act="authmode" data-mode="register">Create account</button></div>
          ${mode === 'login' ? `<form data-submit="login" class="auth-form"><label>Email address<input name="email" type="email" placeholder="you@example.com" autocomplete="username" required></label><label>Password<input name="password" type="password" placeholder="Enter your password" autocomplete="current-password" required></label><button class="wide" type="submit">Sign in <span>→</span></button></form>` : `
          <form data-submit="register" class="auth-form" id="registerform">
            <label>Full name<input name="name" autocomplete="name" required minlength="2" maxlength="80" placeholder="Your full name"></label>
            <label>Email address<input name="email" type="email" autocomplete="email" required placeholder="you@example.com"></label>
            <label>Password<input name="password" type="password" autocomplete="new-password" required minlength="8" maxlength="72" placeholder="At least 8 characters"></label>
            <label>Mobile number</label><div class="phone-row"><input name="phone" autocomplete="tel" type="tel" required placeholder="+91 98765 43210" aria-label="Mobile number"><button class="alt" type="button" data-act="registrationotp">Send code</button></div>
            <div id="registration-otp" class="otp-panel" hidden><label>6-digit verification code<input name="otp" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="000000"></label><p class="muted" id="otp-message"></p></div>
            <button class="wide" type="submit">Verify & create account <span>→</span></button>
            <p class="muted fineprint">${customer?'After phone verification, submit a photo ID and recent selfie for identity review before your first booking.':'After phone verification, submit a photo ID and recent selfie. Approval is required before your profile can go live.'}</p>
          </form>`}
          <p class="auth-switch">${customer?'Offer a service instead?':'Looking for a service?'} <a href="${location.protocol}//${host}:${customer?'8081':'8080'}">${customer?'Partner portal':'Customer portal'} ↗</a></p>
        </div>
      </section><footer class="public-foot"><span>© Ustaad Marketplace</span><span>Local skills. Real connections.</span></footer>`);
  }
  async function startSession(r) {
    if (ADMIN_PORTAL && r.user.role !== 'ADMIN') throw Error('This portal is available to administrators only.');
    if (r.user.role !== ROLE && r.user.role !== 'ADMIN')
      throw Error(tr(`This is the ${roleName()} app. Please use the other app for this account.`, 'कृपया सही ऐप का उपयोग करें।'));
    setTokens(r.tokens.accessToken, r.tokens.refreshToken);
    user = r.user;
    startGlobalPoll();
    await home();
  }

  /* ---------- home ---------- */
  async function loadProfile() {
    const p = await api('/account/profile');
    user = { ...user, ...p };
    return p;
  }
  async function home() {
    currentNav='home';
    if (!user) return authView();
    loading();
    await show(async () => {
      if (user.role === 'ADMIN') return adminView(ADMIN_PORTAL?'customeridentity':'provideridentity');
      const p = await loadProfile();
      return ROLE === 'PROVIDER' ? providerHome(p) : customerHome(p);
    });
  }
  function phoneBanner(p) {
    return p.phoneVerifiedAt ? '' : `<div class="card warnbox"><b>${tr('Verify your phone', 'अपना फोन सत्यापित करें')}</b><p>${ROLE === 'CUSTOMER' ? tr('You must verify your phone number before you can book a service.', 'बुकिंग से पहले फोन सत्यापन आवश्यक है।') : tr('Phone verification is required before your profile can go live.', 'प्रोफ़ाइल लाइव होने से पहले फोन सत्यापन आवश्यक है।')}</p><button data-act="profile">${tr('Verify now', 'अभी सत्यापित करें')}</button></div>`;
  }
  const metric = (label,value,detail='') => `<div class="metric"><span>${esc(label)}</span><strong>${esc(value)}</strong>${detail?`<small>${esc(detail)}</small>`:''}</div>`;
  const upcoming = (d) => `<section class="card upcoming"><div class="row between"><h2>Upcoming appointments</h2><button class="alt" data-act="bookings">All bookings →</button></div>${d.upcoming.length?d.upcoming.map(b=>`<div class="appointment row between"><div><b>${esc(b.service.name)}</b><p class="muted">${when(b.preferredAt)}</p></div>${statusPill(b.status)}<button class="alt" data-act="booking" data-id="${esc(b.id)}">Details</button></div>`).join(''):'<p class="muted">No upcoming appointments. Your scheduled work will appear here.</p>'}</section>`;
  const identityBanner = (p) => { const status=(ROLE==='PROVIDER'?p.providerProfile:p.customerProfile)?.identityStatus || 'NOT_SUBMITTED'; return `<div class="identity-strip ${status==='APPROVED'?'approved':''}"><div><div class="eyebrow">ACCOUNT SECURITY</div><h3>${status==='APPROVED'?'Identity reviewed':status==='PENDING'?'Identity review in progress':status==='REJECTED'?'Identity review needs attention':'Complete your identity review'}</h3><p>${status==='APPROVED'?'Your identity review is approved.':status==='PENDING'?'Your document and selfie are awaiting review. Access is unlocked after approval.':'Submit a masked Aadhaar or alternate photo ID and a recent selfie. Approval is required before using marketplace services.'}</p></div><button class="${status==='APPROVED'?'alt':''}" data-act="identity">${status==='APPROVED'?'View status':status==='PENDING'?'Check status':'Verify identity'} →</button></div>`; };
  async function customerHome(p) {
    const d=await api('/account/dashboard');
    layout(`<section class="dash-heading"><div><div class="eyebrow">YOUR HOME / OVERVIEW</div><h1><span>${tr('Hello', 'नमस्ते')}</span>, ${esc(p.name.split(' ')[0])}.</h1><p class="muted">What needs taking care of today?</p></div><button data-act="search">Find a professional →</button></section>
      ${phoneBanner(p)}${identityBanner(p)}<div class="safety-strip"><div><b>Trust & safety</b><small>Trusted contacts, emergency help and incident reporting</small></div><button class="alt" data-act="safety">Safety centre →</button></div>
      <section class="search-banner"><div><h2>What can we help you with?</h2><p>Repairs, maintenance and everyday home services.</p></div><button class="alt" data-act="search">${icon('search')} Search services</button></section>
      <div class="metric-grid">${metric('Active bookings',d.active)}${metric('Completed services',d.completed)}${metric('Recorded service cost',money(d.recordedAmount),'Final service amounts, not actual payments')}</div>
      <section class="service-section"><div class="row between"><h2>Find a service</h2><button class="alt" data-act="search">All services →</button></div><div class="service-grid">${[['Electrician','01','Electrical repairs'],['Plumber','02','Leaks & fittings'],['Carpenter','03','Furniture & fixtures'],['Cleaning','04','Home upkeep']].map(([name,num,desc])=>`<button class="service-tile" data-act="quicksearch" data-query="${name}"><span class="service-icon">${icon(name)}</span><strong>${name}</strong><small>${desc}</small><span class="tile-arrow">↗</span></button>`).join('')}</div></section>
      ${upcoming(d)}<div class="quick-grid"><button class="quick-link" data-act="saved">${icon('saved')}<span><b>Saved professionals</b><small>Return to your shortlist</small></span><span>→</span></button><button class="quick-link" data-act="payments">${icon('payments')}<span><b>Payments & receipts</b><small>View transaction history</small></span><span>→</span></button></div><div class="card row between"><div><h3>Profile & saved addresses</h3><p class="muted">Manage your contact details and service locations.</p></div><button class="alt" data-act="profile">Manage account →</button></div>`);
  }
  async function providerHome(p) {
    const pp = p.providerProfile || {};
    const profileDone = !!(pp.title && pp.description && pp.latitude != null);
    const steps = [
      [!!p.phoneVerifiedAt, tr('Verify your phone', 'फोन सत्यापित करें'), 'profile'],
      [pp.identityStatus==='APPROVED', tr('Complete mandatory identity review'), 'identity'],
      [pp.backgroundStatus==='APPROVED','Complete background verification','background'],
      [profileDone, tr('Complete your professional profile and work address', 'प्रोफेशनल प्रोफ़ाइल और कार्य पता पूरा करें'), 'pprofile'],
      [(pp.services || []).some((s) => s.active), tr('Add at least one service', 'कम से कम एक सेवा जोड़ें'), 'services'],
      [(pp.availability || []).some((a) => a.enabled), tr('Set your working hours', 'काम के घंटे तय करें'), 'availability'],
    ];
    const live = pp.backgroundStatus==='APPROVED' && pp.identityStatus==='APPROVED' && !!pp.approvedAt && p.status === 'ACTIVE';
    const d = await api('/account/dashboard');
    const pending = d.pending;
    layout(`
      <section class="dash-heading"><div><div class="eyebrow">PARTNER WORKSPACE / OVERVIEW</div><h1><span>${tr('Hello', 'नमस्ते')}</span>, ${esc(p.name.split(' ')[0])}.</h1><p class="muted">Manage your work and stay ready for the next job.</p></div><button data-act="bookings">Manage requests →</button></section>
      ${phoneBanner(p)}${identityBanner(p)}<div class="safety-strip"><div><b>Trust & safety</b><small>Trusted contacts, emergency help and incident reporting</small></div><button class="alt" data-act="safety">Safety centre →</button></div>
      <div class="metric-grid">${metric('New requests',d.pending)}${metric('Active jobs',d.active)}${metric('Completed jobs',d.completed)}${metric('Recorded job value',money(d.recordedAmount),'Not a payment balance')}</div>
      <div class="card ${live ? 'okbox' : 'warnbox'}">
        ${live
          ? `<b>${pp.listingPaused ? tr('Your listing is paused', 'आपकी लिस्टिंग रुकी हुई है') : tr('Your profile is live and visible to customers', 'आपकी प्रोफ़ाइल लाइव है')}</b>
             <p><button class="alt" data-act="togglelisting" data-paused="${pp.listingPaused ? '1' : ''}">${pp.listingPaused ? tr('Resume listing', 'लिस्टिंग चालू करें') : tr('Pause listing', 'लिस्टिंग रोकें')}</button></p>`
          : `<b>${tr('Finish these steps to go live', 'लाइव होने के लिए ये चरण पूरे करें')}</b>
             <ul class="steps">${steps.map(([ok, label, act]) => `<li class="${ok ? 'done' : ''}">${ok ? '✓' : '○'} ${ok ? esc(label) : `<a href="#" data-act="${act}">${esc(label)}</a>`}</li>`).join('')}</ul>
             <p class="muted">${tr('Identity and background reviews are mandatory. Skill certificates are optional.')}</p>`}
      </div>
      <div class="grid">
        <div class="card"><h3>Payment records</h3><p class="muted">Track online collections and refunds.</p><button class="alt" data-act="payments">Open payments</button></div>
        <div class="card"><h3>${tr('My bookings', 'मेरी बुकिंग')}</h3><p class="muted">${pending} ${tr('waiting for your reply', 'आपके जवाब की प्रतीक्षा')}</p><button data-act="bookings">${tr('Open', 'खोलें')}</button></div>
        <div class="card"><h3>${tr('Professional profile', 'प्रोफेशनल प्रोफ़ाइल')}</h3><button class="alt" data-act="pprofile">${tr('Edit', 'बदलें')}</button></div>
        <div class="card"><h3>${tr('Services', 'सेवाएँ')}</h3><button class="alt" data-act="services">${tr('Manage', 'प्रबंधित करें')}</button></div>
        <div class="card"><h3>${tr('Working hours', 'काम के घंटे')}</h3><button class="alt" data-act="availability">${tr('Set', 'तय करें')}</button></div>
        <div class="card"><h3>${tr('Skill certificates (optional)')}</h3><button class="alt" data-act="verification">${tr('Certificate', 'प्रमाणपत्र')}</button></div>
        <div class="card"><h3>${tr('Reviews & trust score', 'समीक्षाएँ और ट्रस्ट स्कोर')}</h3><p class="muted">${pp.trustScore ? tr('Trust score', 'ट्रस्ट स्कोर') + ': ' + Math.round(pp.trustScore.score) : '—'}</p><button class="alt" data-act="myreviews">${tr('Open', 'खोलें')}</button></div>
        <div class="card"><h3>${tr('Account', 'खाता')}</h3><button class="alt" data-act="profile">${tr('Profile', 'प्रोफ़ाइल')}</button></div>
      </div>${upcoming(d)}`);
  }

  async function identityView() {
    currentNav='identity';
    loading('home');
    await show(async()=>{
      const data=await api(identityPath()), status=data.identityStatus, review=data.identityReview;
      const canSubmit=!['APPROVED','PENDING'].includes(status);
      layout(`<section class="card narrow identity-page"><div class="eyebrow">ACCOUNT SECURITY / STEP 2</div><h1>Confirm your identity</h1><p class="muted">${ROLE==='PROVIDER'?'A reviewer compares your ID portrait with your recent selfie. Optional AI assistance can highlight similarity and quality signals. You cannot go live or accept new jobs before approval.':'A reviewer compares the ID portrait with your recent selfie. Optional AI assistance can highlight similarity and quality signals. No booking can be created before approval.'}</p><div class="status-line"><b>Review status</b><span class="pill ${status==='APPROVED'?'ok':status==='REJECTED'?'bad':'warn'}">${esc(tr(status.replaceAll('_',' ')))}</span></div>${review?.reason?`<p class="error">${esc(review.reason)}</p>`:''}
      ${canSubmit?`<form data-submit="identitysubmit"><label>Photo ID type<select name="documentType"><option value="MASKED_AADHAAR">Masked Aadhaar</option><option value="PASSPORT">Passport (alternate ID)</option><option value="DRIVING_LICENCE">Driving licence (alternate ID)</option></select></label><p class="muted">Use a masked Aadhaar with the first eight digits hidden. Keep the portrait and secure QR visible. Do not upload an unmasked Aadhaar.</p><div class="upload-grid"><label class="upload-box"><b>01 / Photo ID</b><span>JPEG or PNG, up to 2 MB</span><input type="file" name="document" accept="image/jpeg,image/png" required></label><label class="upload-box"><b>02 / Recent selfie</b><span>Face visible, good lighting, no filters</span><input type="file" name="selfie" accept="image/jpeg,image/png"></label></div><section class="camera-panel"><div class="row between"><div><h3>Camera capture</h3><p class="muted">Optional: capture a centred selfie and then move sideways for a second frame.</p></div><button class="alt" type="button" data-act="idcamera">Open camera</button></div><video id="id-camera-video" playsinline autoplay muted hidden></video><p id="id-camera-status" aria-live="polite" class="muted">You can instead choose a synthetic sample selfie above.</p><div class="row"><button type="button" class="alt" id="id-camera-capture" data-act="idcapture" disabled>Capture frame</button><button type="button" class="alt" data-act="idcamerareset">Clear camera captures</button></div></section><label class="consent"><input type="checkbox" name="aiConsent"> I consent to optional local face similarity, text readability and camera movement analysis for this review. The extra camera frame is not stored; the summary is removed after review or expiry.</label><label class="consent"><input type="checkbox" name="masked" required> I have masked sensitive document numbers where applicable and uploaded a separate selfie.</label><label class="consent"><input type="checkbox" name="consent" required> I consent to use of these images for identity review only. They are deleted after a decision or seven days; a review record remains.</label><p class="muted fineprint">Local demonstration: use synthetic sample images only. Use only test images. Automated checks are advisory, not government authentication or spoof-resistant liveness.</p><button type="submit" class="wide">Submit for review →</button></form>`:status==='PENDING'?`<p>Submitted ${when(review.createdAt)}. Evidence expires ${when(review.expiresAt)}.</p>${aiPanel(review.aiAssessment)}<p class="muted">An administrator will make the final review decision.</p><button class="alt" data-act="identity">Refresh status</button>`:`<p>${ROLE==='PROVIDER'?'Your review was approved. Complete your professional onboarding to go live.':'Your review was approved. You can now request services.'}</p><button data-act="${ROLE==='PROVIDER'?'home':'search'}">${ROLE==='PROVIDER'?'Return to overview':'Find services'} →</button>`}</section>`,'home');
    },'home');
  }
  /* ---------- local-only camera and review signals ---------- */
  let cameraStream=null, cameraSelfie=null, cameraMotion=null, cameraGeneration=0;
  function stopCamera(){
    cameraGeneration++;
    if(cameraStream) cameraStream.getTracks().forEach(track=>track.stop());
    cameraStream=null;
    const video=$('#id-camera-video'); if(video){video.srcObject=null;video.hidden=true;}
    const capture=$('#id-camera-capture'); if(capture)capture.disabled=true;
  }
  function resetCamera(){stopCamera();cameraSelfie=null;cameraMotion=null;}
  addEventListener('pagehide',resetCamera);
  const aiText={
    SIMILAR:'Higher facial similarity',LOW_SIMILARITY:'Low facial similarity — compare carefully',UNCERTAIN:'Uncertain facial similarity',
    NO_SINGLE_FACE:'Exactly one face was not detected in each image',POOR_QUALITY:'Face image quality needs review',UNAVAILABLE:'Check unavailable',
    TEXT_DETECTED:'Readable text detected',TEXT_UNCLEAR:'Text unclear or insufficient',MOVEMENT_OBSERVED:'Movement observed (not verified liveness)',
    MOVEMENT_UNCLEAR:'Movement not confirmed',NOT_REQUESTED:'Not requested'
  };
  const signal=(v)=>esc(aiText[v]||'Not available');
  function aiPanel(a,admin=false){
    if(!a||a.state==='NOT_REQUESTED')return '<div class="ai-review"><b>Manual review</b><p class="muted">Optional AI assistance was not requested or this submission predates the upgrade.</p></div>';
    if(a.state!=='ANALYZED')return '<div class="ai-review"><b>AI assistance unavailable</b><p class="muted">A reviewer must compare both images manually.</p></div>';
    return `<section class="ai-review"><div class="row between"><b>AI-assisted checks</b><span class="pill warn">Advisory only</span></div><div class="ai-checks"><div><small>Face similarity</small><strong>${signal(a.face)}</strong>${admin&&typeof a.similarity==='number'?`<small>Cosine score: ${esc(a.similarity.toFixed(3))} (not a probability)</small>`:''}</div><div><small>Document readability</small><strong>${signal(a.ocr)}</strong></div><div><small>Camera movement</small><strong>${signal(a.motion)}</strong></div></div><p class="muted fineprint">Not official ID authentication or spoof-resistant liveness. A human decision is required.</p></section>`;
  }
  async function captureCameraFrame(video){
    if(!video.videoWidth||!video.videoHeight) throw Error('Wait until the camera image is visible.');
    const canvas=document.createElement('canvas'), factor=Math.min(1,640/Math.max(video.videoWidth,video.videoHeight));
    canvas.width=Math.round(video.videoWidth*factor);canvas.height=Math.round(video.videoHeight*factor);
    canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.82));
    if(!blob||blob.size>850000)throw Error('Camera capture failed. Try again.');
    return blob;
  }
  /* ---------- profile / phone / addresses ---------- */
  async function profileView() {
    currentNav='profile';
    loading('home');
    await show(async () => {
      const p = await loadProfile();
      const addrs = p.customerProfile?.addresses || [];
      layout(`
        <div class="card">
          <h2>${tr('Profile', 'प्रोफ़ाइल')}</h2>
          <form data-submit="saveName" class="row"><input name="name" value="${esc(p.name)}" minlength="2" required style="flex:1"><button type="submit" class="alt">${tr('Save name', 'नाम सहेजें')}</button></form>
          <p class="muted">${esc(p.email)} · ${esc(p.phone)}</p>
          ${p.phoneVerifiedAt
            ? `<span class="pill ok">✓ ${tr('Phone verified', 'फोन सत्यापित')}</span>`
            : `<div id="otpbox"><span class="pill warn">${tr('Phone not verified', 'फोन सत्यापित नहीं')}</span> <button data-act="sendotp">${tr('Send OTP', 'OTP भेजें')}</button></div>`}
        </div>
        ${identityBanner(p)}${ROLE === 'CUSTOMER' ? `
        <div class="card">
          <h3>${tr('Saved addresses', 'सहेजे गए पते')}</h3>
          ${addrs.length ? addrs.map((a) => `<div class="row between"><span><b>${esc(a.label)}</b>: ${esc(a.line1)}, ${esc(a.city)}, ${esc(a.state)} ${esc(a.postalCode)}</span><button class="alt" data-act="deladdr" data-id="${esc(a.id)}">${tr('Remove', 'हटाएँ')}</button></div>`).join('') : `<p class="muted">${tr('No saved addresses yet.', 'अभी कोई पता नहीं।')}</p>`}
          <form data-submit="addAddress">
            <div class="grid2">
              <input name="label" placeholder="${tr('Label (Home, Office)', 'नाम (घर, ऑफिस)')}" required>
              <input name="line1" placeholder="${tr('House / street / locality', 'मकान / गली / इलाका')}" required minlength="3">
              <input name="city" placeholder="${tr('City', 'शहर')}" required minlength="2">
              <input name="state" placeholder="${tr('State', 'राज्य')}" required minlength="2">
              <input name="postalCode" placeholder="${tr('Postal code', 'पिन कोड')}" required minlength="3">
            </div>
            <button type="submit">${tr('Add address', 'पता जोड़ें')}</button>
            <p class="muted">${tr('Location and distance are calculated automatically.', 'स्थान और दूरी अपने आप निकाली जाती है।')}</p>
          </form>
        </div>` : ''}`, 'home');
    }, 'home');
  }

  /* ---------- customer: search / provider / booking ---------- */
  async function searchView(prefill) {
    currentNav='search';
    loading('home');
    await show(async () => {
      let addrs = [];
      try { addrs = (await loadProfile()).customerProfile?.addresses || []; } catch { /* optional */ }
      const q = prefill || {};
      layout(`
        <div class="card">
          <h2>${tr('Find a professional', 'प्रोफेशनल खोजें')}</h2>
          <form data-submit="doSearch">
            <input name="query" value="${esc(q.query || '')}" placeholder="${tr('Service: cleaner, sweeper, electrician…', 'सेवा: क्लीनर, स्वीपर, इलेक्ट्रीशियन…')}">
            ${addrs.length ? `<select data-act="pickaddr" id="savedsel"><option value="">${tr('Use a saved address…', 'सहेजा हुआ पता चुनें…')}</option>${addrs.map((a) => `<option value="${esc(`${a.line1}, ${a.city}, ${a.state} ${a.postalCode}`)}">${esc(a.label)} – ${esc(a.line1)}</option>`).join('')}</select>` : ''}
            <input name="address" id="addrfield" value="${esc(q.address || ctx.address || '')}" placeholder="${tr('Full address or locality (e.g. Model Town, Ludhiana)', 'पूरा पता या इलाका (जैसे Model Town, Ludhiana)')}" required minlength="5">
            <select name="distanceKm"><option value="10">≤ 10 km</option><option value="25">≤ 25 km</option><option value="50" selected>≤ 50 km</option><option value="100">≤ 100 km</option></select>
            <button type="submit">${tr('Search', 'खोजें')}</button>
          </form>
          <p class="muted">${tr('AI-assisted matching includes synonyms and related services.', 'AI समान और संबंधित सेवाएँ भी खोजता है।')}</p>
        </div>
        <div id="results">${ctx.results.length ? resultCards(ctx.results) : ''}</div>`, 'home');
    }, 'home');
  }
  function resultCards(list) {
    if (!list.length) return `<div class="card"><p>${tr('No matching providers found. Try a wider distance or a different service word.', 'कोई प्रोफेशनल नहीं मिला। दूरी बढ़ाएँ या दूसरा शब्द आज़माएँ।')}</p></div>`;
    return list.map((p) => `
      <div class="card row between">
        <div class="row">${p.profilePhotoUrl ? `<img class="avatar" alt="" src="${esc(p.profilePhotoUrl)}">` : '<div class="avatar"></div>'}
          <div>
            <h3>${esc(p.user.name)} ${p.identityVerified ? `<span class="verified">✓ ${tr('Verified', 'सत्यापित')}</span>` : ''}</h3>
            <p>${esc(p.title || '')} · ${p.sameLocality ? tr('Same locality', 'एक ही इलाका') : p.distanceKm + ' km ' + tr('away', 'दूर')}</p>
            <p class="muted">${esc((p.services || []).map((s) => s.service.name).join(', '))} · ★ ${Number(p.averageRating).toFixed(1)} (${p.reviewCount})</p>
          </div>
        </div>
        <div class="row"><button class="alt" data-act="saveprovider" data-id="${esc(p.id)}" aria-label="Save ${esc(p.user.name)}">${icon('saved')} Save</button><button data-act="provider" data-id="${esc(p.id)}">${tr('View', 'देखें')}</button></div>
      </div>`).join('');
  }
  async function providerDetail(id) {
    loading('search');
    await show(async () => {
      const p = await api('/search/providers/' + encodeURIComponent(id));
      const meta = ctx.results.find((r) => r.id === id) || {};
      ctx.provider = p;
      const reviews = p.reviews || [];
      const avg = reviews.length ? reviews.reduce((s, r) => s + r.rating, 0) / reviews.length : null;
      const days = (p.availability || []).filter((a) => a.enabled).sort((a, b) => a.weekday - b.weekday);
      layout(`
        <div class="card">
          <div class="row">${(p.verifiedPhotoUrl || p.profilePhotoUrl) ? `<img class="avatar" alt="" src="${esc(p.verifiedPhotoUrl || p.profilePhotoUrl)}">` : ''}
            <div><h2>${esc(p.user.name)} ${(p.badges || []).some((b) => b.type === 'IDENTITY_VERIFIED') ? `<span class="verified">✓ ${tr('Identity verified', 'पहचान सत्यापित')}</span>` : ''}</h2>
            <p class="muted">${esc(p.title || '')} · ${esc(p.city || '')} ${meta.distanceKm != null ? '· ' + (meta.sameLocality ? tr('Same locality', 'एक ही इलाका') : meta.distanceKm + ' km') : ''}</p></div></div>
          <p>${esc(p.description || '')}</p><button class="alt" data-act="saveprovider" data-id="${esc(p.id)}">${icon('saved')} Save professional</button>
          <p class="muted">${p.experienceYears} ${tr('years experience', 'साल का अनुभव')} · ${esc((p.languages || []).join(', '))} · ${avg ? '★ ' + avg.toFixed(1) + ' (' + reviews.length + ')' : tr('No reviews yet', 'अभी कोई समीक्षा नहीं')}${p.trustScore ? ' · ' + tr('Trust', 'ट्रस्ट') + ' ' + Math.round(p.trustScore.score) : ''}</p>
          <p class="muted">${days.length ? days.map((d) => `${dayName(d.weekday)} ${d.startTime}–${d.endTime}`).join(' · ') : ''}</p>
        </div>
        <h3>${tr('Services', 'सेवाएँ')}</h3>
        ${(p.services || []).map((s) => `<div class="card row between"><span><b>${esc(s.service.name)}</b> · ${tr('from', 'से')} ${money(s.startingPrice)}${s.description ? `<br><span class="muted">${esc(s.description)}</span>` : ''}</span><button data-act="bookform" data-pid="${esc(p.id)}" data-sid="${esc(s.serviceId)}">${tr('Book', 'बुक करें')}</button></div>`).join('')}
        <h3>${tr('Reviews', 'समीक्षाएँ')}</h3>
        ${reviews.length ? reviews.map(reviewCard).join('') : `<p class="muted">${tr('No reviews yet.', 'अभी कोई समीक्षा नहीं।')}</p>`}`, 'search');
    }, 'search');
  }
  const reviewCard = (r) => `<div class="card"><div class="stars">${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</div><b>${esc(r.booking?.customer?.user?.name || tr('Customer', 'ग्राहक'))}</b> <span class="pill ok">${tr('Verified booking', 'सत्यापित बुकिंग')}</span><p class="muted">${esc(r.booking?.service?.name || '')}</p><p>${esc(r.text || '')}</p><small class="muted">${when(r.createdAt)}</small></div>`;

  async function bookForm(pid, sid) {
    const current = await loadProfile();
    if(!current.phoneVerifiedAt){toast('Verify your mobile number first','err');return profileView();}
    if(current.customerProfile?.identityStatus!=='APPROVED'){toast('Identity approval is required before booking','err');return identityView();}
    const p = ctx.provider && ctx.provider.id === pid ? ctx.provider : await api('/search/providers/' + encodeURIComponent(pid));
    const svc = (p.services || []).find((s) => s.serviceId === sid);
    if(!svc)throw Error('This service is no longer offered. Choose another service.');
    let addrs = [];
    try { addrs = (await loadProfile()).customerProfile?.addresses || []; } catch { /* optional */ }
    const min = new Date(Date.now() + 3600000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    layout(`
      <div class="card narrow">
        <h2>${tr('Book', 'बुक करें')}: ${esc(svc?.service.name || '')}</h2>
        <p class="muted">${esc(p.user.name)} · ${tr('from', 'से')} ${money(svc?.startingPrice)}</p>
        <form data-submit="book" data-pid="${esc(pid)}" data-sid="${esc(sid)}">
          <label>${tr('Date & time', 'तारीख और समय')}<input name="when" type="datetime-local" min="${min}" required></label>
          <p class="muted">${tr('Choose a time inside the provider’s working hours (India time). One-hour slots.', 'प्रदाता के काम के घंटों के भीतर समय चुनें (भारतीय समय)। एक घंटे का स्लॉट।')}</p>
          ${addrs.length ? `<select data-act="pickbookaddr"><option value="">${tr('Use a saved address…', 'सहेजा हुआ पता चुनें…')}</option>${addrs.map((a) => `<option value="${esc(`${a.line1}, ${a.city}, ${a.state} ${a.postalCode}`)}" data-lat="${a.latitude ?? ''}" data-lng="${a.longitude ?? ''}">${esc(a.label)} – ${esc(a.line1)}</option>`).join('')}</select>` : ''}
          <textarea name="address" id="bookaddr" placeholder="${tr('Complete service address', 'पूरा सेवा पता')}" required minlength="3">${esc(ctx.address || '')}</textarea>
          <input type="hidden" name="lat" id="booklat"><input type="hidden" name="lng" id="booklng">
          <textarea name="problem" placeholder="${tr('Describe the work needed', 'काम का विवरण')}" required minlength="3"></textarea>
          <textarea name="extra" placeholder="${tr('Additional instructions (optional)', 'अतिरिक्त निर्देश (वैकल्पिक)')}"></textarea>
          <button type="submit">${tr('Request booking', 'बुकिंग का अनुरोध करें')}</button>
        </form>
      </div>`, 'search');
  }

  /* ---------- bookings ---------- */
  function bookingCards(rows) {
    if (!rows.length) return `<div class="card"><p class="muted">${tr('No bookings yet.', 'अभी कोई बुकिंग नहीं।')}</p></div>`;
    return rows.map((b) => {
      const other = user.role === 'CUSTOMER' ? b.provider?.user?.name : user.role === 'PROVIDER' ? b.customer?.user?.name : `${b.customer?.user?.name} → ${b.provider?.user?.name}`;
      return `<div class="card row between"><div><h3>${esc(b.service?.name || tr('Booking', 'बुकिंग'))} · ${esc(other || '')}</h3><p>${statusPill(b.status)} <span class="muted">${when(b.preferredAt)}</span></p></div><button data-act="booking" data-id="${esc(b.id)}">${tr('Open', 'खोलें')}</button></div>`;
    }).join('');
  }
  function filteredBookings(rows) { const done=['COMPLETED','REVIEWED','REJECTED','CANCELLED_BY_CUSTOMER','CANCELLED_BY_PROVIDER','NO_SHOW']; return bookingCards(rows.filter(b=>bookingFilter==='ALL'||(bookingFilter==='ACTIVE'&&!done.includes(b.status))||(bookingFilter==='HISTORY'&&done.includes(b.status))||(bookingFilter==='PENDING'&&b.status==='PENDING'))); }
  async function bookingsView() {
    currentNav='bookings';
    loading('home');
    await show(async()=>{
      const rows=await api('/bookings');
      layout(`<div class="dash-heading"><div><div class="eyebrow">WORKSPACE / BOOKINGS</div><h1>My bookings</h1><p class="muted">Track requests, upcoming work and past appointments.</p></div></div><div class="tabs">${[['ALL','All'],['ACTIVE','Active'],['PENDING','Pending'],['HISTORY','History']].map(([v,label])=>`<button class="${bookingFilter===v?'':'alt'}" data-act="bookingfilter" data-filter="${v}">${label}</button>`).join('')}</div><div id="list">${filteredBookings(rows)}</div>`,'home');
      every(10000,async()=>{const rows=await api('/bookings');if($('#list'))$('#list').innerHTML=filteredBookings(rows);});
    },'home');
  }
  const CHAT_OK = ['CONFIRMED', 'PROVIDER_ON_THE_WAY', 'IN_PROGRESS', 'AWAITING_CUSTOMER_CONFIRMATION', 'COMPLETED', 'REVIEWED'];
  const tbtn = (id, status, label, cls = '', confirmMsg = '') =>
    `<button class="${cls}" data-act="transition" data-id="${esc(id)}" data-status="${status}" ${confirmMsg ? `data-confirm="${esc(confirmMsg)}"` : ''}>${label}</button>`;
  function actionsFor(b) {
    const s = b.status;
    const id = b.id;
    const role = user.role;
    let a = '';
    if (role === 'PROVIDER') {
      if (s === 'PENDING') a += tbtn(id, 'ACCEPTED', tr('Accept request', 'अनुरोध स्वीकारें')) + tbtn(id, 'REJECTED', tr('Reject', 'अस्वीकार करें'), 'alt', tr('Reject this request?', 'अनुरोध अस्वीकार करें?'));
      if (s === 'ACCEPTED') a += `<span class="muted">${tr('Waiting for the customer to confirm.', 'ग्राहक की पुष्टि की प्रतीक्षा।')}</span>` + tbtn(id, 'CANCELLED_BY_PROVIDER', tr('Cancel', 'रद्द करें'), 'alt', tr('Cancel this booking? This affects your trust score.', 'बुकिंग रद्द करें? इससे आपका ट्रस्ट स्कोर प्रभावित होगा।'));
      if (s === 'CONFIRMED') a += tbtn(id, 'PROVIDER_ON_THE_WAY', tr('I am on the way', 'मैं रास्ते में हूँ')) + tbtn(id, 'CANCELLED_BY_PROVIDER', tr('Cancel', 'रद्द करें'), 'alt', tr('Cancel this booking? This affects your trust score.', 'बुकिंग रद्द करें? इससे आपका ट्रस्ट स्कोर प्रभावित होगा।'));
      if (s === 'PROVIDER_ON_THE_WAY') a += tbtn(id, 'IN_PROGRESS', tr('Start work', 'काम शुरू करें'));
      if (s === 'IN_PROGRESS') a += `<form data-submit="finish" data-id="${esc(id)}" class="row"><input name="amount" type="number" min="0" step="any" placeholder="${tr('Final amount (₹)', 'अंतिम राशि (₹)')}" required style="width:200px"><button type="submit">${tr('Submit final amount', 'अंतिम राशि जमा करें')}</button></form>` + tbtn(id, 'DISPUTED', tr('Raise dispute', 'विवाद उठाएँ'), 'alt', tr('Raise a dispute?', 'विवाद उठाएँ?'));
      if (s === 'AWAITING_CUSTOMER_CONFIRMATION') a += `<form data-submit="complete" data-id="${esc(id)}" class="row"><input name="otp" inputmode="numeric" pattern="\\d{6}" maxlength="6" placeholder="${tr('Customer completion OTP', 'ग्राहक का पूर्णता OTP')}" required style="width:220px"><button type="submit">${tr('Complete booking', 'बुकिंग पूर्ण करें')}</button></form>`;
    }
    if (role === 'CUSTOMER') {
      if (s === 'PENDING') a += tbtn(id, 'CANCELLED_BY_CUSTOMER', tr('Cancel request', 'अनुरोध रद्द करें'), 'alt', tr('Cancel this request?', 'अनुरोध रद्द करें?'));
      if (s === 'ACCEPTED') a += tbtn(id, 'CONFIRMED', tr('Confirm booking', 'बुकिंग की पुष्टि करें'));
      if (s === 'CONFIRMED') a += tbtn(id, 'CANCELLED_BY_CUSTOMER', tr('Cancel booking', 'बुकिंग रद्द करें'), 'alt', tr('Cancel this booking?', 'बुकिंग रद्द करें?'));
      if (s === 'PROVIDER_ON_THE_WAY') a += tbtn(id, 'NO_SHOW', tr('Provider did not arrive', 'प्रदाता नहीं आया'), 'alt', tr('Report that the provider did not arrive?', 'बताएँ कि प्रदाता नहीं आया?'));
      if (s === 'IN_PROGRESS' || s === 'AWAITING_CUSTOMER_CONFIRMATION') a += tbtn(id, 'DISPUTED', tr('Raise dispute', 'विवाद उठाएँ'), 'alt', tr('Raise a dispute?', 'विवाद उठाएँ?'));
      if (['ACCEPTED', 'CONFIRMED', 'PROVIDER_ON_THE_WAY', 'IN_PROGRESS', 'AWAITING_CUSTOMER_CONFIRMATION'].includes(s)) a += `<button class="alt" data-act="showotp" data-id="${esc(id)}">${tr('View completion OTP', 'पूर्णता OTP देखें')}</button>`;
    }
    if (role === 'ADMIN') {
      if (s === 'DISPUTED') a += tbtn(id, 'COMPLETED', tr('Resolve: mark completed', 'हल: पूर्ण करें'), '', tr('Mark this booking as completed?', 'बुकिंग पूर्ण मानें?')) + tbtn(id, 'CANCELLED_BY_PROVIDER', tr('Resolve: cancel booking', 'हल: बुकिंग रद्द'), 'alt', tr('Cancel this booking?', 'बुकिंग रद्द करें?'));
      if (s === 'PROVIDER_ON_THE_WAY') a += tbtn(id, 'NO_SHOW', tr('Mark no-show', 'नो-शो मानें'), 'alt');
    }
    return a;
  }
  async function bookingView(id) {
    loading('bookings');
    await show(async () => {
      const b = await api('/bookings/' + encodeURIComponent(id));
      const s = b.status;
      let billing='';if(b.finalAmount!=null){try{billing=paymentCard(b,await api('/payments/'+encodeURIComponent(id)));}catch{billing='<div class="card"><p class="muted">Payment information unavailable. Reload this booking to try again.</p></div>';}}
      const reviewable = user.role === 'CUSTOMER' && s === 'COMPLETED';
      const canComplain = ['CUSTOMER','PROVIDER'].includes(user.role) && ['COMPLETED', 'REVIEWED', 'DISPUTED'].includes(s);
      layout(`
        <div class="card">
          <div class="row between"><h2>${esc(b.service?.name || tr('Booking', 'बुकिंग'))}</h2>${statusPill(s)}</div>
          <p class="muted">${tr('Customer', 'ग्राहक')}: ${esc(b.customer?.user?.name || '')} · ${tr('Provider', 'प्रदाता')}: ${esc(b.provider?.user?.name || '')}</p>
          <p><b>${tr('When', 'कब')}:</b> ${when(b.preferredAt)}<br><b>${tr('Where', 'कहाँ')}:</b> ${esc(b.addressText)}</p>
          <p>${esc(b.problemDescription)}</p>
          ${b.additionalInstructions ? `<p class="muted">${esc(b.additionalInstructions)}</p>` : ''}
          ${b.estimatedPrice != null ? `<p class="muted">Starting estimate: ${money(b.estimatedPrice)} · final amount confirmed after work.</p>` : ''}
          <div class="row actions">${actionsFor(b)}</div>
          <div id="otpbox"></div>
          ${user.role==='CUSTOMER'&&s==='PENDING'?`<form class="reschedule-form" data-submit="reschedule" data-id="${esc(id)}"><label>Change requested appointment (before acceptance)<input name="when" type="datetime-local" required></label><button class="alt" type="submit">Request new time</button></form>`:''}
          ${['CONFIRMED','PROVIDER_ON_THE_WAY','IN_PROGRESS'].includes(s)&&user.role!=='ADMIN'?`<button class="alt" data-act="calendar" data-id="${esc(id)}">${icon('bookings')} Add to calendar</button>`:''}
          ${user.role==='CUSTOMER'&&['COMPLETED','REVIEWED','CANCELLED_BY_CUSTOMER','CANCELLED_BY_PROVIDER','REJECTED'].includes(s)?`<button class="alt" data-act="bookform" data-pid="${esc(b.providerId)}" data-sid="${esc(b.serviceId)}">Book again</button>`:''}
        </div>${billing}
        ${reviewable ? `<div class="card"><h3>${tr('Review (optional)', 'समीक्षा (वैकल्पिक)')}</h3><form data-submit="review" data-id="${esc(id)}"><select name="rating">${[5, 4, 3, 2, 1].map((n) => `<option value="${n}">${'★'.repeat(n)} (${n})</option>`).join('')}</select><textarea name="text" placeholder="${tr('Share your experience', 'अपना अनुभव बताएँ')}"></textarea><button type="submit">${tr('Submit review', 'समीक्षा भेजें')}</button></form></div>` : ''}
        ${canComplain ? `<div class="card"><h3>${tr('Raise a complaint', 'शिकायत दर्ज करें')}</h3><form data-submit="complaint" data-id="${esc(id)}"><textarea name="reason" placeholder="${tr('Describe the problem (at least 10 characters)', 'समस्या बताएँ (कम से कम 10 अक्षर)')}" required minlength="10"></textarea><button type="submit" class="alt">${tr('Submit complaint', 'शिकायत भेजें')}</button></form></div>` : ''}
        ${CHAT_OK.includes(s) && user.role !== 'ADMIN' ? `<div class="card"><h3>${tr('Chat', 'चैट')}</h3><div id="msgs" class="chat"></div><form data-submit="chatsend" data-id="${esc(id)}" class="row"><input name="body" placeholder="${tr('Type a message…', 'संदेश लिखें…')}" maxlength="2000" required autocomplete="off" style="flex:1"><button type="submit">${tr('Send', 'भेजें')}</button></form></div>` : ''}
        <div class="card"><h3>${tr('History', 'इतिहास')}</h3><ul class="history">${(b.statusHistory || []).slice().sort((x, y) => new Date(x.createdAt) - new Date(y.createdAt)).map((h) => `<li>${statusPill(h.toStatus)} <span class="muted">${when(h.createdAt)}</span></li>`).join('')}</ul></div>`, user.role === 'ADMIN' ? 'adminbookings' : 'bookings');
      if (CHAT_OK.includes(s) && user.role !== 'ADMIN') {
        await loadChat(id);
        every(4000, () => loadChat(id));
      }
      every(8000, async () => {
        const n = await api('/bookings/' + encodeURIComponent(id));
        if (n.status !== s) bookingView(id);
      });
    }, 'bookings');
  }
  let lastChatCount = -1;
  async function loadChat(id) {
    const box = $('#msgs');
    if (!box) return;
    const rows = await api('/chat/' + encodeURIComponent(id) + '/messages');
    if (rows.length === lastChatCount && box.dataset.id === id) return;
    lastChatCount = rows.length;
    box.dataset.id = id;
    box.innerHTML = rows.length
      ? rows.map((m) => `<div class="bubble ${m.senderId === user.id ? 'mine' : ''}">${esc(m.body)}<small>${new Date(m.createdAt).toLocaleTimeString(lang+'-IN', { timeStyle: 'short' })}</small></div>`).join('')
      : `<p class="muted">${tr('No messages yet.', 'अभी कोई संदेश नहीं।')}</p>`;
    box.scrollTop = box.scrollHeight;
  }

  /* ---------- notifications ---------- */
  function notifText(n) {
    if (n.title === 'Service completion OTP') return tr('A completion OTP was generated. Open the booking to view it.', 'पूर्णता OTP बना है। देखने के लिए बुकिंग खोलें।');
    if (n.title === 'Booking update') { const x = STATUS[n.body]; return x ? tr(x[0], x[1]) : n.body; }
    return n.body;
  }
  async function notificationsView() {
    loading('home');
    await show(async () => {
      const rows = await api('/account/notifications');
      unread = rows.filter((n) => !n.readAt).length;
      layout(`<div class="row between"><h2>${tr('Notifications', 'सूचनाएँ')}</h2>${unread ? `<button class="alt" data-act="readall">${tr('Mark all read', 'सभी पढ़ी हुई करें')}</button>` : ''}</div>
        ${rows.length ? rows.map((n) => `<div class="card ${n.readAt ? '' : 'unread'}"><b>${esc(n.title)}</b><p>${esc(notifText(n))}</p><small class="muted">${when(n.createdAt)}</small></div>`).join('') : `<p class="muted">${tr('Nothing here yet.', 'अभी कुछ नहीं।')}</p>`}`, 'home');
      setBell();
    }, 'home');
  }

  /* ---------- provider: profile / services / availability / verification ---------- */
  async function providerProfileView() {
    loading('home');
    await show(async () => {
      const p = await api('/providers/me');
      layout(`
        <div class="card narrow">
          <h2>${tr('Professional profile', 'प्रोफेशनल प्रोफ़ाइल')}</h2>
          <form data-submit="saveProvider">
            <label>${tr('Title', 'शीर्षक')}<input name="title" value="${esc(p.title || '')}" placeholder="${tr('e.g. Electrician', 'जैसे इलेक्ट्रीशियन')}" required minlength="2"></label>
            <label>${tr('Description (min 10 characters)', 'विवरण (कम से कम 10 अक्षर)')}<textarea name="description" required minlength="10">${esc(p.description || '')}</textarea></label>
            <label>${tr('Work address / locality', 'कार्य पता / इलाका')}<input name="address" value="${esc(p.addressText || '')}" placeholder="${tr('e.g. Model Town, Ludhiana, Punjab', 'जैसे Model Town, Ludhiana, Punjab')}" required minlength="5"></label>
            <label>${tr('City', 'शहर')}<input name="city" value="${esc(p.city || '')}" required minlength="2"></label>

            <label>${tr('Years of experience', 'अनुभव (वर्ष)')}<input name="years" type="number" min="0" max="80" value="${p.experienceYears ?? 0}" required></label>
            <label>${tr('Languages (comma separated)', 'भाषाएँ (कॉमा से अलग)')}<input name="langs" value="${esc((p.languages || []).join(', '))}" placeholder="Hindi, Punjabi, English" required></label>
            <label>${tr('Service radius (km)', 'सेवा दायरा (किमी)')}<input name="radius" type="number" min="1" max="200" value="${p.serviceRadiusKm ?? 15}" required></label>
            <button type="submit">${tr('Save profile', 'प्रोफ़ाइल सहेजें')}</button>
            <p class="muted">${tr('Coordinates and locality are detected automatically from your address.', 'पते से निर्देशांक और इलाका अपने आप पता चलते हैं।')}</p>
          </form>
        </div>`, 'home');
    }, 'home');
  }
  async function servicesView() {
    currentNav='services';
    loading('home');
    await show(async () => {
      const [p, cats] = await Promise.all([api('/providers/me'), api('/categories')]);
      const mine = new Set((p.services || []).map((s) => s.serviceId));
      const options = cats.flatMap((c) => (c.services || []).filter((s) => !mine.has(s.id)).map((s) => `<option value="${esc(s.id)}">${esc(c.name)} – ${esc(s.name)}</option>`));
      layout(`
        <h2>${tr('My services', 'मेरी सेवाएँ')}</h2>
        ${(p.services || []).length ? (p.services || []).map((s) => `
          <div class="card"><form data-submit="saveService" data-sid="${esc(s.serviceId)}" class="row between">
            <span><b>${esc(s.service.name)}</b> ${s.active ? '' : `<span class="pill bad">${tr('Paused', 'रुकी')}</span>`}</span>
            <span class="row"><input name="price" type="number" min="0" step="any" value="${Number(s.startingPrice)}" style="width:130px" required>
            <input type="hidden" name="description" value="${esc(s.description || '')}">
            <label class="row"><input type="checkbox" name="active" ${s.active ? 'checked' : ''} style="width:auto"> ${tr('Active', 'सक्रिय')}</label>
            <button type="submit" class="alt">${tr('Save', 'सहेजें')}</button></span>
          </form></div>`).join('') : `<p class="muted">${tr('No services yet.', 'अभी कोई सेवा नहीं।')}</p>`}
        ${options.length ? `<div class="card"><h3>${tr('Add from the catalogue', 'सूची से जोड़ें')}</h3><form data-submit="addCatalog" class="row"><select name="serviceId" style="flex:1">${options.join('')}</select><input name="price" type="number" min="0" step="any" placeholder="${tr('Starting price ₹', 'शुरुआती कीमत ₹')}" required style="width:170px"><button type="submit">${tr('Add', 'जोड़ें')}</button></form></div>` : ''}
        <div class="card"><h3>${tr('Add any other service', 'कोई और सेवा जोड़ें')}</h3>
          <form data-submit="addCustom"><input name="name" placeholder="${tr('Cleaner, sweeper, tutor…', 'क्लीनर, स्वीपर, ट्यूटर…')}" required minlength="2"><input name="price" type="number" min="0" step="any" placeholder="${tr('Starting price ₹', 'शुरुआती कीमत ₹')}" required><textarea name="description" placeholder="${tr('Description (optional)', 'विवरण (वैकल्पिक)')}"></textarea><button type="submit">${tr('Add service', 'सेवा जोड़ें')}</button></form></div>`, 'home');
    }, 'home');
  }
  async function availabilityView() {
    currentNav='availability';
    loading('home');
    await show(async () => {
      const p = await api('/providers/me');
      const by = new Map((p.availability || []).map((a) => [a.weekday, a]));
      const hasAny = by.size > 0;
      const row = (d) => {
        const a = by.get(d);
        const enabled = hasAny ? !!a?.enabled : d >= 1 && d <= 6;
        return `<div class="row between"><label class="row" style="width:110px"><input type="checkbox" name="en${d}" ${enabled ? 'checked' : ''} style="width:auto"> ${dayName(d)}</label><span class="row"><input type="time" name="s${d}" value="${a?.startTime || '09:00'}" required style="width:130px"> – <input type="time" name="e${d}" value="${a?.endTime || '18:00'}" required style="width:130px"></span></div>`;
      };
      layout(`
        <div class="card narrow">
          <h2>${tr('Working hours', 'काम के घंटे')}</h2>
          <p class="muted">${tr('Times are in Indian Standard Time. Customers can only book inside these hours.', 'समय भारतीय मानक समय में है। ग्राहक केवल इन्हीं घंटों में बुक कर सकते हैं।')}</p>
          <form data-submit="saveAvailability">${[1, 2, 3, 4, 5, 6, 0].map(row).join('')}<button type="submit">${tr('Save working hours', 'काम के घंटे सहेजें')}</button></form>
        </div>`, 'home');
    }, 'home');
  }
  async function verificationView() {
    loading('home');
    await show(async () => {
      const p = await loadProfile();
      const pp = p.providerProfile || {};
      const badges = pp.badges || [];
      const has = (t) => badges.some((b) => b.type === t);
      const reqs = pp.verifications || [];
      layout(`
        <div class="card">
          <h2>${tr('Skill certificates (optional)')}</h2>
          ${identityBanner(p)}<p>Skill certificates are optional and may improve trust ranking.</p>
          <p><span class="pill ${p.phoneVerifiedAt ? 'ok' : 'warn'}">${tr('Phone', 'फोन')}</span> <span class="pill ${pp.identityStatus==='APPROVED' ? 'ok' : ''}">${tr('Identity', 'पहचान')}</span> <span class="pill ${has('SKILL_VERIFIED') ? 'ok' : ''}">${tr('Skill', 'कौशल')}</span></p>
        </div>
        <div class="card"><h3>${tr('Skill certificate', 'कौशल प्रमाणपत्र')}</h3>
          <form data-submit="uploadCert">
            <select name="documentType">${['ITI', 'APPRENTICESHIP', 'SKILL_INDIA', 'TRADE_LICENCE', 'DIPLOMA', 'OTHER'].map((d) => `<option>${d}</option>`).join('')}</select>
            <input name="file" type="file" accept="application/pdf,image/png,image/jpeg" required>
            <button type="submit">${tr('Upload for review', 'समीक्षा के लिए भेजें')}</button>
            <p class="muted">PDF / PNG / JPEG, ≤ 5 MB. ${tr('Files are stored privately and removed after 7 days.', 'फ़ाइलें निजी रूप से रखी जाती हैं और 7 दिन बाद हट जाती हैं।')}</p>
          </form></div>
        ${reqs.length ? `<div class="card"><h3>${tr('My requests', 'मेरे अनुरोध')}</h3>${reqs.map((r) => `<p>${esc(r.verificationType)} · ${esc(r.documentType)} · <span class="pill">${esc(r.status)}</span>${r.rejectionReason ? ` <span class="muted">${esc(r.rejectionReason)}</span>` : ''}</p>`).join('')}</div>` : ''}`, 'home');
    }, 'home');
  }
  async function myReviewsView() {
    loading('home');
    await show(async () => {
      const [rows, hist] = await Promise.all([api('/account/reviews'), api('/account/trust-history')]);
      layout(`<h2>${tr('Reviews', 'समीक्षाएँ')}</h2>${rows.length ? rows.map(reviewCard).join('') : `<p class="muted">${tr('No reviews yet.', 'अभी कोई समीक्षा नहीं।')}</p>`}
        <h3>${tr('Trust score history', 'ट्रस्ट स्कोर इतिहास')}</h3>${hist.length ? hist.slice(0, 10).map((h) => `<div class="card row between"><span>${Math.round(h.previousScore)} → <b>${Math.round(h.newScore)}</b> <span class="muted">${esc(h.reason)}</span></span><small class="muted">${when(h.createdAt)}</small></div>`).join('') : `<p class="muted">—</p>`}`, 'home');
    }, 'home');
  }

  /* ---------- administrator ---------- */
  const adminTabs = (cur) => `<div class="tabs">${[['customeridentity','Customer ID reviews'],['provideridentity','Provider ID reviews'],['verifications', tr('Provider verifications', 'सत्यापन')], ['complaints', tr('Complaints', 'शिकायतें')], ['adminbookings', tr('Bookings', 'बुकिंग')]].map(([k, l]) => `<button class="${cur === k ? '' : 'alt'}" data-act="admintab" data-tab="${k}">${l}</button>`).join('')}</div>`;
  async function adminView(tab) {
    loading();
    await show(async () => {
      if (['customeridentity','provideridentity'].includes(tab)) {
        const isProvider=tab==='provideridentity';
        const rows=await api(identityAdminPath(tab));
        layout(`<div class="dash-heading"><div><div class="eyebrow">ADMIN / IDENTITY REVIEW</div><h1>${isProvider?'Provider identity reviews':'Customer identity reviews'}</h1><p class="muted">Review document authenticity and compare portraits before approving. AI signals are advisory. Evidence is private and expires automatically. In the local demo, use synthetic documents and treat all approvals as test decisions.</p></div></div>${adminTabs(tab)}<div class="review-queue-summary"><span class="pill warn">${rows.length} pending in this queue</span><button class="alt" data-act="admintab" data-tab="${tab}">Refresh queue</button></div>${rows.length?rows.map(r=>`<section class="card"><h3>${esc((isProvider?r.providerProfile:r.customerProfile).user.name)}</h3><p class="muted">${esc((isProvider?r.providerProfile:r.customerProfile).user.email)} · ${esc(r.documentType)} · ${when(r.createdAt)}</p>${aiPanel(r.aiAssessment,true)}<button class="alt" data-act="identityevidence" data-tab="${tab}" data-id="${esc(r.id)}">Open both images</button><div class="upload-grid" id="identity-${esc(r.id)}"></div><form data-submit="identitydecision" data-tab="${tab}" data-id="${esc(r.id)}"><label class="consent"><input type="checkbox" name="photoMatch"> I independently compared both portraits and they appear to match (AI is advisory).</label><label class="consent"><input type="checkbox" name="documentChecked"> I checked the document's authenticity through an appropriate trusted method (including secure QR signature for Aadhaar).</label><label>Reason for rejection / resubmission<textarea name="reason" maxlength="500"></textarea></label><div class="row"><button type="submit" value="APPROVED">Approve review</button><button type="submit" class="alt" value="REJECTED">Reject / resubmit</button></div></form></section>`).join(''):'<div class="card"><p>No pending identity reviews.</p></div>'}`);
      } else if (tab === 'verifications') {
        const rows = await api('/admin/verifications');
        layout(`<h2>${tr('Administrator', 'प्रशासक')}</h2>${adminTabs(tab)}
          ${rows.length ? rows.map((v) => {
            const hasEv = Array.isArray(v.evidence) ? v.evidence.length > 0 : !!v.evidence;
            const meta = Array.isArray(v.metadata) ? v.metadata[0] : v.metadata;
            return `<div class="card"><b>${esc(v.provider?.user?.name || '')}</b> <span class="muted">${esc(v.provider?.user?.email || '')}</span>
              <p>${esc(v.verificationType)} · ${esc(v.documentType)} · <span class="pill">${esc(v.status)}</span> <span class="muted">${esc(v.source)}</span></p>
              ${meta ? `<p class="muted">${esc(meta.issuerName || '')} ${esc(meta.maskedReference || '')} · ${meta.sourceVerified ? tr('source verified', 'स्रोत सत्यापित') : tr('simulated – not source verified', 'सिमुलेटेड – स्रोत सत्यापित नहीं')}</p>` : ''}
              ${hasEv ? `<button class="alt" data-act="evidence" data-id="${esc(v.id)}">${tr('View evidence', 'प्रमाण देखें')}</button><div id="ev-${esc(v.id)}"></div>` : ''}
              <form data-submit="decide" data-id="${esc(v.id)}" class="row"><input name="reason" placeholder="${tr('Reason / note', 'कारण / टिप्पणी')}" style="flex:1">
                <button type="submit" name="status" value="APPROVED">${tr('Approve', 'स्वीकृत')}</button>
                <button type="submit" name="status" value="RESUBMISSION_REQUIRED" class="alt">${tr('Ask to resubmit', 'दोबारा भेजें')}</button>
                <button type="submit" name="status" value="REJECTED" class="alt">${tr('Reject', 'अस्वीकृत')}</button></form>
              <p><button class="alt" data-act="suspend" data-id="${esc(v.providerId)}">${tr('Suspend provider', 'प्रदाता निलंबित करें')}</button></p></div>`;
          }).join('') : `<p class="muted">${tr('No pending verification requests.', 'कोई लंबित सत्यापन अनुरोध नहीं।')}</p>`}
          <p><button class="alt" data-act="cleanup">${tr('Delete expired evidence files', 'समाप्त प्रमाण फ़ाइलें हटाएँ')}</button></p>`);
      } else if (tab === 'complaints') {
        const rows = await api('/admin/complaints');
        layout(`<h2>${tr('Administrator', 'प्रशासक')}</h2>${adminTabs(tab)}
          ${rows.length ? rows.map((c) => `<div class="card"><p><span class="pill">${esc(c.status)}</span> <span class="muted">${when(c.createdAt)}</span></p><p>${esc(c.reason)}</p>${c.resolution ? `<p class="muted">${esc(c.resolution)}</p>` : ''}
            <p><button class="alt" data-act="booking" data-id="${esc(c.bookingId)}">${tr('Open booking', 'बुकिंग खोलें')}</button></p>
            <form data-submit="resolve" data-id="${esc(c.id)}" class="row"><select name="status"><option value="UNDER_REVIEW">UNDER_REVIEW</option><option value="RESOLVED">RESOLVED</option><option value="REJECTED">REJECTED</option></select><input name="resolution" placeholder="${tr('Resolution note', 'समाधान टिप्पणी')}" required minlength="3" style="flex:1"><button type="submit">${tr('Save', 'सहेजें')}</button></form></div>`).join('') : `<p class="muted">${tr('No complaints.', 'कोई शिकायत नहीं।')}</p>`}`);
      } else {
        const rows = await api('/bookings');
        layout(`<h2>${tr('Administrator', 'प्रशासक')}</h2>${adminTabs('adminbookings')}${bookingCards(rows)}`);
      }
    });
  }

  const launchHead=(title,sub)=>`<section class="dash-heading"><div><div class="eyebrow">USTAAD / TRUST & SAFETY</div><h1>${title}</h1><p class="muted">${sub}</p></div></section>`;
  const launchStatus=s=>`<span class="pill ${['APPROVED','RESOLVED','RECORDED'].includes(s)?'ok':s==='REJECTED'?'bad':'warn'}">${esc(s||'NOT SUBMITTED')}</span>`;
  const bookingOptions=rows=>rows.map(b=>`<option value="${esc(b.id)}">${esc(b.service.name)} · ${when(b.preferredAt)} · ${esc(b.status)}</option>`).join('');
  async function safetyView(){currentNav='safety';loading();await show(async()=>{const d=await api('/launch/safety');const opts=bookingOptions(d.bookings);layout(`${launchHead('Safety centre','Stay connected and report concerns during a service.')}
    <section class="safety-emergency"><div><h2>Need immediate help?</h2><p>For an emergency in India, call 112. Ustaad does not dispatch emergency responders or monitor your location.</p></div><a class="emergency-call" href="tel:112">Call 112</a></section>
    <div class="grid"><section class="card"><h2>Trusted contacts</h2><p class="muted">Add someone who has agreed to be contacted. Only you can see this list.</p>${d.contacts.map(c=>`<div class="row between"><div><b>${esc(c.name)}</b><p>${esc(c.phone)}</p></div><button class="alt" data-act="removecontact" data-id="${esc(c.id)}">Remove</button></div>`).join('')}<form data-submit="addcontact"><label>Name<input name="name" required maxlength="80"></label><label>Phone number<input name="phone" type="tel" placeholder="+91 9876543210" required></label><label class="consent"><input type="checkbox" name="consent" required> I have permission to save this contact.</label><button type="submit">Add contact</button></form></section>
    <section class="card"><h2>Share appointment</h2><p class="muted">Prepare a booking summary for a trusted person. This does not share live location or automatically send a message.</p>${opts?`<form data-submit="sharebooking"><label>Booking<select name="bookingId">${opts}</select></label><label>Recipient<select name="contact">${d.contacts.map(c=>`<option value="${esc(c.phone)}">${esc(c.name)}</option>`).join('')}<option value="">Choose using device / copy</option></select></label><label class="consent"><input name="includeAddress" type="checkbox"> Include service address in message</label><button type="submit">Prepare message</button></form><div id="share-result"></div>`:'<p>No bookings yet.</p>'}</section></div>
    <section class="card"><h2>Report a safety concern</h2><p class="muted">This is a support request, not an emergency alert.</p>${opts?`<form data-submit="safetyreport"><label>Booking<select name="bookingId">${opts}</select></label><label>Category<select name="category"><option>HARASSMENT</option><option>UNSAFE_CONDUCT</option><option>FRAUD</option><option>THREAT</option><option>OTHER</option></select></label><label>Details<textarea name="details" required minlength="3" maxlength="2000"></textarea></label><button type="submit">Submit safety report</button></form>`:'<p>No bookings yet.</p>'}${d.reports.map(r=>`<div class="launch-record"><div class="row between"><b>${esc(r.category)}</b>${launchStatus(r.status)}</div><p>${esc(r.details)}</p>${r.resolution?`<p>${esc(r.resolution)}</p>`:''}</div>`).join('')}</section>`);});}
  async function privacyView(){currentNav='privacy';loading();await show(async()=>{const rows=await api('/launch/privacy');layout(`${launchHead('Privacy centre','Manage your data and account requests.')}<section class="card"><h2>Privacy notice</h2><p>Ustaad uses account details, verification records, bookings, messages and payment references to provide marketplace services, support and fraud prevention. Identity images are kept temporarily for review. Payment details are handled by the gateway; Ustaad does not store card numbers. Booking and financial records may be retained for disputes, legal and accounting obligations.</p><p>Use the request form for access, correction, erasure or privacy concerns. Account deactivation blocks sign-in and removes saved contacts, addresses and active identity images; other records require an assessed retention and deletion process. This draft notice must be finalized before public launch.</p><button class="alt" data-act="exportprivacy">Download account summary</button></section><section class="card"><h2>Submit a privacy request</h2><form data-submit="privacyrequest"><label>Request type<select name="kind"><option value="ACCESS">Access my data</option><option value="CORRECTION">Correct my data</option><option value="ERASURE">Delete or deactivate my account</option><option value="GRIEVANCE">Privacy complaint</option></select></label><label>Details<textarea name="details" required minlength="3" maxlength="2000"></textarea></label><label class="consent"><input type="checkbox" name="confirm" required> I confirm this request concerns my own account.</label><button type="submit">Submit request</button></form></section><section class="card"><h2>Request history</h2>${rows.map(r=>`<div class="launch-record"><div class="row between"><b>${esc(r.kind)}</b>${launchStatus(r.status)}</div><p>${esc(r.details)}</p><p>${esc(r.resolution||'')}</p></div>`).join('')||'<p>No requests yet.</p>'}</section>`);});}
  async function reviewView(kind){currentNav=kind==='background'?'background':'externalidentity';loading();await show(async()=>{const r=await api('/launch/'+kind);const bg=kind==='background';layout(`${launchHead(bg?'Background verification':'External identity checks',bg?'Required before providers go live.':'Request an authorized document and liveness check.')}<section class="card"><div class="row between"><h2>Review status</h2>${launchStatus(r?.status)}</div><p>${bg?'An administrator must obtain and check an actual external background result before approval.':'An administrator must obtain a real external document and liveness result. This application does not perform facial matching or official Aadhaar authentication.'}</p><p>Use only authorized services, with informed consent and alternative ID options. Do not submit Aadhaar numbers, biometrics, or police records in free-text fields.</p>${r?.reason?`<p>${esc(r.reason)}</p>`:''}${!r||r.status==='REJECTED'?`<form data-submit="launchreview" data-kind="${kind}"><label class="consent"><input name="consent" type="checkbox" required> I consent to an authorized external check for this purpose.</label><button type="submit">Request review</button></form>`:'<p>Refresh this page to check your status.</p>'}</section>`);});}
  function settlementRows(rows,admin){return rows.map(r=>`<section class="card"><div class="row between"><h3>${esc(r.booking.service.name)}</h3>${launchStatus(r.status)}</div><p>Collected: ${money(r.amountPaise/100)} · Refunded: ${money(r.refundedPaise/100)} · Net collection: ${money(r.netPaise/100)}</p>${r.record?`<p>Externally recorded transfer: ${money(r.record.amountPaise/100)} · ${esc(r.record.reference)}</p>`:''}${admin&&r.status==='NOT_RECORDED'?`<form data-submit="recordsettlement" data-id="${esc(r.id)}"><label>Actual transfer amount (INR)<input name="amount" type="number" min="0.01" max="${r.netPaise/100}" step="0.01" required></label><label>External transfer reference<input name="reference" required minlength="4" maxlength="100"></label><label class="consent"><input name="confirmed" type="checkbox" required> I verified the completed external transfer and its amount.</label><button type="submit">Record external transfer</button></form>`:''}</section>`).join('')||'<section class="card"><p>No captured live payments to reconcile. Test and demo payments are excluded.</p></section>';}
  async function settlementsView(){currentNav='settlements';loading();await show(async()=>{const rows=await api('/launch/settlements');layout(`${launchHead('Settlements','Track captured live payments and externally recorded transfers.')}<section class="card"><p>Net collection is not an available payout balance. Transfers must be completed using an approved external settlement service. This ledger never initiates a bank transfer.</p></section>${settlementRows(rows,false)}`);});}
  const launchAdminTabs=(cur)=>`<div class="tabs">${[['reports','Safety reports'],['privacy','Privacy requests'],['background','Background verification'],['external-identity','External identity checks'],['settlements','Settlements']].map(([k,l])=>`<button class="${cur===k?'':'alt'}" data-act="launchadmin" data-kind="${k}">${l}</button>`).join('')}</div>`;
  async function launchAdminView(kind='reports'){loading();await show(async()=>{const rows=await api('/admin/launch/'+kind);layout(`${launchHead('Trust & operations','Review requests and reconcile confirmed external activity.')}${adminTabs('')}${launchAdminTabs(kind)}${kind==='settlements'?settlementRows(rows,true):rows.map(r=>`<section class="card"><div class="row between"><h3>${esc(r.category||r.kind||r.providerId||r.userId)}</h3>${launchStatus(r.status)}</div><p class="muted">Account / provider: ${esc(r.userId||r.providerId||'')} · ${esc(r.bookingId||'')}</p><p>${esc(r.details||r.reason||'')}</p>${['OPEN','PENDING','UNDER_REVIEW'].includes(r.status)?`<form data-submit="launchdecision" data-kind="${kind}" data-id="${esc(r.id)}">${['background','external-identity'].includes(kind)?`<label>Result<select name="status"><option>REJECTED</option><option>APPROVED</option></select></label><label>Authorized source<input name="source" maxlength="100"></label><label>External case reference (not an ID number)<input name="reference" maxlength="120"></label><label class="consent"><input type="checkbox" name="verified"> I checked the actual external result and verified this reference.</label>${kind==='external-identity'?'<label class="consent"><input type="checkbox" name="documentVerified"> Document verification passed externally.</label><label class="consent"><input type="checkbox" name="livenessVerified"> Liveness check passed externally.</label>':''}`:`<label>Decision<select name="status"><option>UNDER_REVIEW</option><option>RESOLVED</option>${kind==='privacy'?'<option>REJECTED</option>'+ (r.kind==='ERASURE'?'<option>DEACTIVATE</option>':''):''}</select></label>`}<label>Reason / resolution<textarea name="reason" required minlength="3" maxlength="2000"></textarea></label><button type="submit">Save decision</button></form>`:''}</section>`).join('')||'<section class="card"><p>No requests yet.</p></section>'}`);});}

  /* ---------- actions (click) ---------- */
  const A = {
    async exportprivacy(){const data=await api('/launch/privacy/export');downloadFile('ustaad-account-summary.json',JSON.stringify(data,null,2),'application/json');},
    safety:safetyView,privacy:privacyView,background:()=>reviewView('background'),externalidentity:()=>reviewView('external-identity'),settlements:settlementsView,launchadmin:el=>launchAdminView(el.dataset.kind||'reports'),
    async removecontact(el){await api('/launch/contacts/'+encodeURIComponent(el.dataset.id),{method:'DELETE'});return safetyView();},
    async copyshare(){const t=$('#share-text')?.value;if(!t)return;try{await navigator.clipboard.writeText(t);toast('Message copied');}catch{$('#share-text').select();toast('Select and copy the message manually');}},

    payments:paymentsView,saved:savedView,
    async saveprovider(el){await api('/marketplace/saved/'+encodeURIComponent(el.dataset.id),{method:'PUT'});el.textContent='Saved ✓';toast('Professional saved');},
    async unsave(el){await api('/marketplace/saved/'+encodeURIComponent(el.dataset.id),{method:'DELETE'});return savedView();},
    async pay(el){el.disabled=true;try{await payBooking(el.dataset.id);}finally{if(el.isConnected)el.disabled=false;}},
    async reconcile(el){await api('/payments/'+encodeURIComponent(el.dataset.id)+'/reconcile',{method:'POST'});toast('Payment status refreshed');return bookingView(el.dataset.id);},
    receipt:el=>receiptDownload(el.dataset.id),calendar:el=>calendarDownload(el.dataset.id),
    home,
    logout() { api('/auth/logout', { method: 'POST', body: { refreshToken: refresh || 'x'.repeat(20) } }).catch(() => {}); setTokens('', ''); user = null; unread = 0; stopGlobalPoll(); ctx = { results: [], address: '', provider: null }; authView(); },
    authmode: (el) => authView('', el.dataset.mode),
    identity: identityView,
    async idcamera(){
      const form=$('form[data-submit="identitysubmit"]');
      if(!form) return;
      resetCamera();
      const generation=cameraGeneration;
      if(!navigator.mediaDevices?.getUserMedia)throw Error('Camera unavailable. Use localhost or HTTPS, or upload a sample image.');
      const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:{ideal:640},height:{ideal:480}},audio:false});
      if(generation!==cameraGeneration||!form.isConnected){stream.getTracks().forEach(t=>t.stop());return;}
      cameraStream=stream;
      const video=$('#id-camera-video');video.srcObject=stream;video.hidden=false;
      try{await video.play();}catch(e){stopCamera();throw e;}
      if(generation!==cameraGeneration||!form.isConnected)return;
      $('#id-camera-status').textContent='Centre your face and capture the first frame.';
      $('#id-camera-capture').disabled=false;
    },
    async idcapture(el){
      const video=$('#id-camera-video'), generation=cameraGeneration;
      if(!cameraStream||!video)return;
      el.disabled=true;
      try{
        const blob=await captureCameraFrame(video);
        if(generation!==cameraGeneration||!el.isConnected)return;
        if(!cameraSelfie){
          cameraSelfie=blob;
          $('#id-camera-status').textContent='First frame saved. Move your face sideways inside the frame, then capture again (optional).';
        }else{
          cameraMotion=blob;stopCamera();
          $('#id-camera-status').textContent='Two frames captured. Enable optional AI consent to include the motion check.';
        }
      }finally{if(el.isConnected&&cameraStream)el.disabled=false;}
    },
    idcamerareset(){
      resetCamera();
      const status=$('#id-camera-status');if(status)status.textContent='Camera captures cleared. Choose an image or open the camera.';
    },
    bookingfilter: (el)=>{bookingFilter=el.dataset.filter;return bookingsView();},
    quicksearch: (el)=>searchView({query:el.dataset.query}),
    async registrationotp(el) {
      const form=$('#registerform'), phone=normalizePhone(form.elements.phone.value);
      if(!/^\+[1-9]\d{9,14}$/.test(phone)) throw Error('Enter a valid mobile number with country code');
      el.disabled=true;
      try {
        const d=await api('/auth/registration-otp',{method:'POST',body:{phone,role:ROLE}});
        if (!form.isConnected) return;
        registrationChallenge={id:d.challengeId,phone};form.elements.phone.value=phone;form.elements.otp.required=true;
        $('#registration-otp').hidden=false;form.elements.otp.value='';$('#otp-message').textContent=d.developmentOtp?'DEMO ONLY · no SMS sent. Test code: '+d.developmentOtp:'SMS requested. Enter the code sent to '+phone+'. Valid for 5 minutes.';
        el.textContent='Resend (60s)';form.elements.otp.focus();setTimeout(()=>{if(el.isConnected){el.disabled=false;el.textContent='Resend code';}},60000);
      }catch(e){el.disabled=false;throw e;}
    },
    async identityevidence(el){
      const id=el.dataset.id, container=$('#identity-'+id); if(!container)return;
      const results=await Promise.all(['document','selfie'].map(async kind=>{const r=await raw(`${identityAdminPath(el.dataset.tab)}/${encodeURIComponent(id)}/${kind}`);if(!r.ok)throw Error('Evidence unavailable');return [kind,await r.blob()];}));
      if(!container.isConnected)return;container.innerHTML=results.map(([kind,blob])=>{const url=URL.createObjectURL(blob);evidenceUrls.add(url);return `<figure><figcaption>${kind==='document'?'Photo ID':'Recent selfie'}</figcaption><img class="review-photo" src="${url}" alt="Submitted ${kind}"></figure>`;}).join('');container.dataset.loaded='1';localize(container);
    },
    profile: profileView, search: () => searchView(), bookings: bookingsView, notifications: notificationsView,
    pprofile: providerProfileView, services: servicesView, availability: availabilityView, verification: verificationView, myreviews: myReviewsView,
    adminbookings: () => adminView('adminbookings'),
    admintab: (el) => adminView(el.dataset.tab),
    booking: (el) => bookingView(el.dataset.id),
    provider: (el) => providerDetail(el.dataset.id),
    bookform: (el) => show(() => bookForm(el.dataset.pid, el.dataset.sid), 'search'),
    pickaddr: () => {},
    pickbookaddr: () => {},
    async sendotp() {
      const d = await api('/auth/send-phone-otp', { method: 'POST', body: { phone: user.phone } }); accountChallenge=d.challengeId;
      $('#otpbox').innerHTML = `<form data-submit="verifyotp" class="row"><input name="otp" inputmode="numeric" pattern="\\d{6}" maxlength="6" value="${esc(d.developmentOtp || '')}" placeholder="OTP" required style="width:160px"><button type="submit">${tr('Verify', 'सत्यापित करें')}</button></form><p class="muted">${d.developmentOtp ? tr('Development mode: the OTP is pre-filled, no SMS is sent.', 'डेवलपमेंट मोड: OTP भरा हुआ है, SMS नहीं भेजा जाता।') : tr('OTP sent by SMS.', 'OTP SMS से भेजा गया।')}</p>`;
    },
    async deladdr(el) { await api('/account/addresses/' + encodeURIComponent(el.dataset.id), { method: 'DELETE' }); toast(tr('Address removed', 'पता हटाया गया')); profileView(); },
    async togglelisting(el) { await api('/account/listing', { method: 'PUT', body: { listingPaused: !el.dataset.paused } }); home(); },
    async transition(el) {
      if (el.dataset.confirm && !confirm(el.dataset.confirm)) return;
      await api(`/bookings/${encodeURIComponent(el.dataset.id)}/transition`, { method: 'POST', body: { status: el.dataset.status } });
      toast(tr('Updated', 'अपडेट हो गया'));
      pollUnread().catch(() => {});
      bookingView(el.dataset.id);
    },
    async showotp(el) {
      const d = await api(`/bookings/${encodeURIComponent(el.dataset.id)}/completion-otp`);
      $('#otpbox').innerHTML = `<div class="okbox card"><b>${tr('Completion OTP', 'पूर्णता OTP')}: <span class="otp">${esc(d.developmentOtp || tr('sent to you', 'आपको भेजा गया'))}</span></b><p class="muted">${tr('Share it with the provider only after you approve the finished work.', 'काम से संतुष्ट होने के बाद ही प्रदाता को बताएँ।')}</p></div>`;
    },
    async readall() { const rows = await api('/account/notifications'); await Promise.all(rows.filter((n) => !n.readAt).map((n) => api(`/account/notifications/${encodeURIComponent(n.id)}/read`, { method: 'POST' }))); notificationsView(); },
    async startdl() {
      if (!confirm(tr('Consent to identity verification? This local build uses development evidence, not live government verification.', 'पहचान सत्यापन की सहमति दें? यह लोकल बिल्ड डेवलपमेंट सिमुलेशन है।'))) return;
      const d = await api('/verification/digilocker/start', { method: 'POST', body: { documentType: 'AADHAAR', consent: true } });
      await api('/verification/digilocker/callback', { method: 'POST', body: { requestId: d.requestId, state: d.state, code: 'development-consent' } });
      toast(tr('Submitted for administrator review', 'प्रशासक समीक्षा के लिए भेजा गया'));
      verificationView();
    },
    async evidence(el) {
      const r = await raw(`/admin/verifications/${encodeURIComponent(el.dataset.id)}/evidence`);
      if (!r.ok) throw Error(tr('Evidence unavailable or expired', 'प्रमाण उपलब्ध नहीं या समाप्त'));
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      $('#ev-' + el.dataset.id).innerHTML = blob.type.startsWith('image/') ? `<img src="${url}" alt="" style="max-width:100%;border-radius:10px">` : `<iframe src="${url}" style="width:100%;height:420px;border:0"></iframe>`;
    },
    async suspend(el) { if (!confirm(tr('Suspend this provider? They will be signed out and hidden from search.', 'प्रदाता को निलंबित करें?'))) return; await api(`/admin/providers/${encodeURIComponent(el.dataset.id)}/suspend`, { method: 'POST', body: {} }); toast(tr('Provider suspended', 'प्रदाता निलंबित')); adminView('verifications'); },
    async cleanup() { const d = await api('/admin/evidence/cleanup', { method: 'POST', body: {} }); toast(`${d.deleted} ${tr('file(s) deleted', 'फ़ाइलें हटाईं')}`); },
  };

  /* ---------- form submissions ---------- */
  const S = {
    async addcontact(f){const d=fd(f);await api('/launch/contacts',{method:'POST',body:{name:d.name,phone:normalizePhone(d.phone),consent:d.consent==='on'}});return safetyView();},
    async sharebooking(f){const d=fd(f),r=await api('/launch/share',{method:'POST',body:{bookingId:d.bookingId,includeAddress:d.includeAddress==='on'}});const target=$('#share-result');if(!target)return;target.innerHTML=`<label>Review message<textarea id="share-text" readonly>${esc(r.text)}</textarea></label><div class="row"><button class="alt" data-act="copyshare">Copy message</button>${d.contact?`<a class="alt" target="_blank" rel="noopener noreferrer" href="https://wa.me/${encodeURIComponent(d.contact.replace(/^\+/,''))}?text=${encodeURIComponent(r.text)}">Open WhatsApp</a>`:''}</div>`;localize(target);},
    async safetyreport(f){await api('/launch/reports',{method:'POST',body:fd(f)});toast('Safety report submitted');return safetyView();},
    async privacyrequest(f){const d=fd(f);await api('/launch/privacy',{method:'POST',body:{...d,confirm:d.confirm==='on'}});return privacyView();},
    async launchreview(f){await api('/launch/'+f.dataset.kind,{method:'POST',body:{consent:fd(f).consent==='on'}});return reviewView(f.dataset.kind);},
    async launchdecision(f){const d=fd(f),kind=f.dataset.kind;if(d.status==='DEACTIVATE'&&!confirm('Deactivate this account? This revokes sessions and removes selected private data.'))return;const body=['background','external-identity'].includes(kind)?{...d,verified:d.verified==='on',documentVerified:d.documentVerified==='on',livenessVerified:d.livenessVerified==='on'}:{status:d.status,resolution:d.reason};await api('/admin/launch/'+kind+'/'+encodeURIComponent(f.dataset.id),{method:'POST',body});return launchAdminView(kind);},
    async recordsettlement(f){const d=fd(f);await api('/admin/launch/settlements/'+encodeURIComponent(f.dataset.id),{method:'POST',body:{amountPaise:Math.round(Number(d.amount)*100),reference:d.reference,confirmed:d.confirmed==='on'}});return launchAdminView('settlements');},

    async reschedule(f){const date=new Date(fd(f).when);if(!Number.isFinite(date.getTime())||date<=new Date())throw Error('Choose a future appointment');await api('/marketplace/bookings/'+encodeURIComponent(f.dataset.id)+'/reschedule',{method:'POST',body:{preferredAt:date.toISOString()}});toast('Appointment updated');return bookingView(f.dataset.id);},
    async login(f) { const d = fd(f); await startSession(await api('/auth/login', { method: 'POST', body: { email: d.email.trim(), password: d.password } })); },
    async register(f) {
      const d=fd(f),phone=normalizePhone(d.phone);
      if(!registrationChallenge || registrationChallenge.phone!==phone || !/^[0-9]{6}$/.test(d.otp||'')) throw Error('Request and enter the verification code for your current mobile number first.');
      await startSession(await api('/auth/register/'+ROLE.toLowerCase(),{method:'POST',body:{name:d.name.trim(),email:d.email.trim(),phone,password:d.password,challengeId:registrationChallenge.id,otp:d.otp}}));registrationChallenge=null;toast('Phone verified and account created');await identityView();
    },
    async identitysubmit(f){
      const d=fd(f), aiConsent=d.aiConsent==='on';
      const chosen=d.selfie?.size?d.selfie:cameraSelfie;
      const follow=aiConsent&&!d.selfie?.size?cameraMotion:null;
      if(cameraSelfie&&d.selfie?.size)throw Error('Choose either the uploaded selfie or the camera capture; clear the other first.');
      const status=$('#id-camera-status');stopCamera();
      if(status)status.textContent='Submitting your evidence; checks may take a few seconds.';
      try{
        const body={documentType:d.documentType,document:await imageData(d.document),selfie:await imageData(chosen),masked:d.masked==='on',consent:d.consent==='on',aiConsent,...(follow?{motionFrame:await imageData(follow)}:{})};
        await api(identityPath(),{method:'POST',body});
        toast('Identity images submitted for administrator review');
        if(f.isConnected)await identityView();
      }catch(e){if(status&&status.isConnected)status.textContent='Submission not completed. Review the error and try again.';throw e;}
    },
    async identitydecision(f,event){const d=fd(f),status=event.submitter?.value;if(!status)return;if(status==='APPROVED'&&$('#identity-'+f.dataset.id)?.dataset.loaded!=='1')throw Error('Open and review both images before approval.');await api(`${identityAdminPath(f.dataset.tab)}/${encodeURIComponent(f.dataset.id)}/decision`,{method:'POST',body:{status,photoMatch:d.photoMatch==='on',documentChecked:d.documentChecked==='on',reason:d.reason||''}});toast('Review decision saved');adminView(f.dataset.tab);},
    async saveName(f) { await api('/account/profile', { method: 'PUT', body: { name: fd(f).name.trim() } }); user.name = fd(f).name.trim(); toast(tr('Saved', 'सहेजा गया')); profileView(); },
    async verifyotp(f) { await api('/auth/verify-phone-otp', { method: 'POST', body: { phone: user.phone, otp: fd(f).otp, challengeId: accountChallenge } }); toast(tr('Phone verified', 'फोन सत्यापित')); profileView(); },
    async addAddress(f) { const d = fd(f); await api('/account/addresses', { method: 'POST', body: { label: d.label.trim(), line1: d.line1.trim(), city: d.city.trim(), state: d.state.trim(), postalCode: d.postalCode.trim() } }); toast(tr('Address added', 'पता जोड़ा गया')); profileView(); },
    async doSearch(f) {
      const d = fd(f);
      ctx.address = d.address.trim();
      const params = new URLSearchParams({ address: ctx.address, distanceKm: d.distanceKm });
      if (d.query.trim()) params.set('query', d.query.trim());
      $('#results').innerHTML = `<p class="muted">${tr('Searching…', 'खोज रहे हैं…')}</p>`;
      try { ctx.results = await api('/search/providers?' + params); } catch (e) { $('#results').innerHTML = ''; throw e; }
      $('#results').innerHTML = resultCards(ctx.results);
    },
    async book(f) {
      const d = fd(f);
      const dt = new Date(d.when);
      if (isNaN(dt)) throw Error(tr('Choose a valid date and time', 'सही तारीख और समय चुनें'));
      const body = { providerId: f.dataset.pid, serviceId: f.dataset.sid, addressText: d.address.trim(), problemDescription: d.problem.trim(), preferredAt: dt.toISOString(), additionalInstructions: (d.extra || '').trim() };
      if (d.lat && d.lng) { body.latitude = Number(d.lat); body.longitude = Number(d.lng); }
      await api('/bookings', { method: 'POST', body });
      toast(tr('Booking requested', 'बुकिंग का अनुरोध भेजा गया'));
      bookingsView();
    },
    async finish(f) { await api(`/bookings/${encodeURIComponent(f.dataset.id)}/transition`, { method: 'POST', body: { status: 'AWAITING_CUSTOMER_CONFIRMATION', finalAmount: Number(fd(f).amount) } }); toast(tr('Final amount submitted', 'अंतिम राशि जमा')); bookingView(f.dataset.id); },
    async complete(f) { await api(`/bookings/${encodeURIComponent(f.dataset.id)}/transition`, { method: 'POST', body: { status: 'COMPLETED', otp: fd(f).otp.trim() } }); toast(tr('Booking completed', 'बुकिंग पूर्ण')); bookingView(f.dataset.id); },
    async review(f) { const d = fd(f); await api('/reviews', { method: 'POST', body: { bookingId: f.dataset.id, rating: Number(d.rating), text: (d.text || '').trim() } }); toast(tr('Thank you for your review', 'समीक्षा के लिए धन्यवाद')); bookingView(f.dataset.id); },
    async complaint(f) { await api('/account/complaints', { method: 'POST', body: { bookingId: f.dataset.id, reason: fd(f).reason.trim() } }); toast(tr('Complaint submitted', 'शिकायत दर्ज')); bookingView(f.dataset.id); },
    async chatsend(f) { const body = fd(f).body.trim(); if (!body) return; await api(`/chat/${encodeURIComponent(f.dataset.id)}/messages`, { method: 'POST', body: { body } }); f.reset(); lastChatCount = -1; await loadChat(f.dataset.id); },
    async saveProvider(f) {
      const d = fd(f);
      const body = { title: d.title.trim(), description: d.description.trim(), addressText: d.address.trim(), city: d.city.trim(), experienceYears: Number(d.years), languages: d.langs.split(',').map((x) => x.trim()).filter(Boolean), serviceRadiusKm: Number(d.radius) };

      await api('/providers/me', { method: 'PUT', body });
      toast(tr('Profile saved', 'प्रोफ़ाइल सहेजी गई'));
      home();
    },
    async saveService(f) { const d = fd(f); await api('/account/services/' + encodeURIComponent(f.dataset.sid), { method: 'PUT', body: { startingPrice: Number(d.price), description: d.description || '', active: d.active === 'on' } }); toast(tr('Saved', 'सहेजा गया')); servicesView(); },
    async addCatalog(f) { const d = fd(f); await api('/account/services/' + encodeURIComponent(d.serviceId), { method: 'PUT', body: { startingPrice: Number(d.price), description: '', active: true } }); toast(tr('Service added', 'सेवा जोड़ी गई')); servicesView(); },
    async addCustom(f) { const d = fd(f); await api('/account/services/custom', { method: 'POST', body: { name: d.name.trim(), startingPrice: Number(d.price), description: (d.description || '').trim() } }); toast(tr('Service added', 'सेवा जोड़ी गई')); servicesView(); },
    async saveAvailability(f) {
      const d = fd(f);
      const rows = [0, 1, 2, 3, 4, 5, 6].map((i) => ({ weekday: i, startTime: d['s' + i], endTime: d['e' + i], enabled: d['en' + i] === 'on' }));
      for (const r of rows) if (r.startTime >= r.endTime) throw Error(`${dayName(r.weekday)}: ${tr('end time must be after start time', 'समाप्ति समय शुरुआत के बाद होना चाहिए')}`);
      if (!rows.some((r) => r.enabled)) throw Error(tr('Enable at least one working day', 'कम से कम एक कार्य दिवस चुनें'));
      await api('/account/availability', { method: 'PUT', body: rows });
      toast(tr('Working hours saved', 'काम के घंटे सहेजे गए'));
      home();
    },
    async uploadCert(f) {
      const d = fd(f), file = d.file;
      if (!file || !file.size) throw Error(tr('Choose a file', 'फ़ाइल चुनें'));
      if (file.size > 5000000) throw Error(tr('File must be 5 MB or smaller', 'फ़ाइल 5 MB या उससे छोटी हो'));
      const b64 = await new Promise((res, rej) => { const rd = new FileReader(); rd.onload = () => res(String(rd.result).split(',')[1] || ''); rd.onerror = () => rej(Error('Could not read file')); rd.readAsDataURL(file); });
      await api('/verification/skill', { method: 'POST', body: { documentType: d.documentType, mimeType: file.type, contentBase64: b64 } });
      toast(tr('Submitted for administrator review', 'प्रशासक समीक्षा के लिए भेजा गया'));
      verificationView();
    },
    async decide(f, ev) {
      const status = ev.submitter?.value;
      if (!status) return;
      await api(`/admin/verifications/${encodeURIComponent(f.dataset.id)}/decision`, { method: 'POST', body: { status, reason: fd(f).reason || '' } });
      toast(tr('Decision saved', 'निर्णय सहेजा गया'));
      adminView('verifications');
    },
    async resolve(f) { const d = fd(f); await api(`/admin/complaints/${encodeURIComponent(f.dataset.id)}/resolve`, { method: 'POST', body: { status: d.status, resolution: d.resolution.trim() } }); toast(tr('Saved', 'सहेजा गया')); adminView('complaints'); },
  };

  /* ---------- event delegation ---------- */
  document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled || el.tagName === 'SELECT') return;
    const fn = A[el.dataset.act];
    if (!fn) return;
    e.preventDefault();
    try { await fn(el); } catch (err) { toast(err.message || String(err), 'err'); }
  });
  document.addEventListener('change', (e) => {
    const el = e.target;
    if(el.id==='language-select'){lang=el.value;store.set('lang',lang);localize($('#app'));return;}
    if (el.id === 'savedsel') { const f = $('#addrfield'); if (f && el.value) f.value = el.value; }
    if (el.dataset && el.dataset.act === 'pickbookaddr') {
      const o = el.selectedOptions[0];
      const t = $('#bookaddr');
      if (t && o && o.value) { t.value = o.value; $('#booklat').value = o.dataset.lat || ''; $('#booklng').value = o.dataset.lng || ''; }
    }
  });
  document.addEventListener('input', (e) => {
    if(e.target.name==='phone' && e.target.form?.id==='registerform' && registrationChallenge && normalizePhone(e.target.value)!==registrationChallenge.phone){registrationChallenge=null;const panel=$('#registration-otp');if(panel)panel.hidden=true;e.target.form.elements.otp.required=false;}
    if (e.target.id === 'bookaddr') { const a = $('#booklat'), b = $('#booklng'); if (a) a.value = ''; if (b) b.value = ''; }
  });
  document.addEventListener('submit', async (e) => {
    const f = e.target.closest('form[data-submit]');
    if (!f) return;
    e.preventDefault();
    const fn = S[f.dataset.submit];
    if (!fn) return;
    const btns = [...f.querySelectorAll('button[type=submit]')];
    btns.forEach((b) => { b.disabled = true; });
    try { await fn(f, e); } catch (err) { toast(err.message || String(err), 'err'); } finally { btns.forEach((b) => { b.disabled = false; }); }
  });

  /* ---------- start ---------- */
  (async () => {
    layout(`<p class="muted">${tr('Loading…', 'लोड हो रहा है…')}</p>`);
    if (!access && !refresh) return authView();
    try {
      const p = await api('/account/profile');
      if (ADMIN_PORTAL ? p.role !== 'ADMIN' : p.role !== ROLE && p.role !== 'ADMIN') throw Error('wrong app');
      user = p;
      startGlobalPoll();
      await home();
    } catch {
      setTokens('', '');
      user = null;
      authView();
    }
  })();
})();
