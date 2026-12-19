from playwright.sync_api import sync_playwright
from pathlib import Path
import json
root=Path(__file__).resolve().parents[1]/'web_builds'
with sync_playwright() as pw:
 browser=pw.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
 for role in ['CUSTOMER','PROVIDER']:
  page=browser.new_page(viewport={'width':1280,'height':850});errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
  user={'id':'mock-user','name':'Aarav Singh','email':'aarav@mock.local','phone':'+919876543210','role':role,'status':'ACTIVE','phoneVerifiedAt':'2026-12-01T00:00:00Z','customerProfile':{'identityStatus':'NOT_SUBMITTED','addresses':[]} if role=='CUSTOMER' else None,'providerProfile':{'identityStatus':'APPROVED' if 'marketplace' in __file__ else 'NOT_SUBMITTED','services':[],'availability':[],'title':'','description':''} if role=='PROVIDER' else None}
  folder=root/role.lower()
  script='''window.USTAAD_ROLE=%s; window.USTAAD_API_BASE='https://mock.test'; const mockUser=%s; window.fetch=async(url,o={})=>{const path=url.split('/api/v1').pop();let data={};if(path==='/auth/registration-otp')data={challengeId:'test-id',developmentOtp:'123456',expiresInSeconds:300};else if(path.startsWith('/auth/register/')){const body=JSON.parse(o.body);if(body.otp!=='123456'||body.challengeId!=='test-id')throw Error('OTP payload wrong');data={user:mockUser,tokens:{accessToken:'mock',refreshToken:'mock'}};}else if(path==='/account/profile')data=mockUser;else if(path==='/account/dashboard')data={total:0,active:0,pending:0,completed:0,recordedAmount:0,monthBookedAmount:0,upcoming:[]};else if(['/account/identity','/account/provider-identity'].includes(path))data={identityStatus:'NOT_SUBMITTED',identityReview:null};else if(path==='/bookings'||path==='/account/notifications')data=[];return new Response(JSON.stringify(data),{status:200,headers:{'content-type':'application/json'}});};'''%(json.dumps(role),json.dumps(user))
  page.set_content('<html><head><style>'+ (folder/'ustaad.css').read_text()+'</style></head><body><div id="app"></div><script>'+script+'</script><script>'+(folder/'locale.js').read_text()+'</script><script>'+(folder/'ustaad.js').read_text()+'</script></body></html>')
  page.get_by_role('heading',name='Welcome back').wait_for(timeout=3000);page.screenshot(path=f'test-previews/v4_{role.lower()}_login_preview.png')
  page.get_by_role('button',name='Create account',exact=True).click();page.locator('[name=name]').fill('Aarav Singh');page.locator('[name=email]').fill('aarav@mock.local');page.locator('[name=password]').fill('DemoPass123');page.locator('[name=phone]').fill('9876543210');page.get_by_role('button',name='Send code').click();page.get_by_text('DEMO ONLY',exact=False).wait_for(timeout=3000);page.locator('[name=otp]').fill('123456');page.get_by_role('button',name='Verify & create account').click()
  if role in ['CUSTOMER','PROVIDER']:
   page.get_by_role('heading',name='Confirm your identity').wait_for(timeout=3000);page.screenshot(path=f'test-previews/v4_{role.lower()}_identity_preview.png');page.locator('button.back').click()
  page.get_by_role('heading',name='Hello, Aarav.').wait_for(timeout=3000);page.screenshot(path=f'test-previews/v4_{role.lower()}_dashboard_preview.png');page.get_by_role('button',name='Bookings',exact=True).click();page.get_by_role('button',name='History',exact=True).click();page.get_by_text('No bookings yet.').wait_for(timeout=3000);assert not errors,errors
  page.set_viewport_size({'width':390,'height':844});page.get_by_role('button',name='Sign out').click();page.get_by_role('heading',name='Welcome back').wait_for(timeout=3000);page.screenshot(path=f'test-previews/v4_{role.lower()}_mobile_preview.png');assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
  print(role,'mock browser OTP registration, dashboard, bookings filter, mobile layout PASS');page.close()
 browser.close()
