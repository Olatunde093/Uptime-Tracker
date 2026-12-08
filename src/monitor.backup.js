require('dotenv').config();
const fs = require('fs'); const path = require('path');
const { chromium } = require('playwright'); const OTPAuth = require('otpauth');
const config = require('../config/sites.json'); const db = require('./db');
const { sendTeams } = require('./teams'); const { waitForEmailOtp } = require('./email-otp');
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const visible = async (loc, ms=1500) => { try { await loc.first().waitFor({state:'visible',timeout:ms}); return true; } catch { return false; } };
function pageType(url){ const p=new URL(url).pathname.toLowerCase(); if(p.includes('mfa_googleauth'))return'GOOGLE_MFA'; if(p.includes('mfa_email'))return'EMAIL_MFA'; if(p.includes('risksplash')||p.includes('/risk'))return'RISK'; if(p.includes('login'))return'LOGIN'; if(p.includes('default.aspx'))return'DASHBOARD'; return'UNKNOWN'; }
function lagos(){ return new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Lagos',dateStyle:'medium',timeStyle:'medium'}).format(new Date()); }
async function runSite(browser, site){
 const s=config.shared.selectors, started=Date.now(), startedAt=new Date().toISOString(); let stage='START', page, context;
 const result={siteId:site.id,siteName:site.name,startedAt,completedAt:null,durationMs:0,status:'DOWN',stage,error:null,finalUrl:''};
 try {
  const user=process.env[site.usernameEnv], pass=process.env[site.passwordEnv]; if(!user||!pass) throw new Error('CREDENTIALS_NOT_CONFIGURED');
  context=await browser.newContext({viewport:{width:1440,height:900}}); page=await context.newPage();
  await page.goto(site.baseUrl,{waitUntil:'domcontentloaded',timeout:30000});
  for(let i=0;i<12;i++){
   stage=pageType(page.url()); result.stage=stage;
   if(stage==='RISK') { const heading=page.getByText(/Trading\s*&\s*Investing Risk Disclosure/i); if(!await visible(heading,5000)) throw new Error('RISK_PAGE_CHANGED'); await page.locator(s.riskContinue).click(); await sleep(1000); continue; }
   if(stage==='LOGIN') { await page.locator(s.username).fill(user); await page.locator(s.password).fill(pass); await page.locator(s.signIn).click(); await sleep(1500); continue; }
   if(stage==='GOOGLE_MFA') { const sec=process.env[site.totpSecretEnv]; if(!sec) throw new Error('MFA_TOTP_SECRET_MISSING'); const remain=30-(Math.floor(Date.now()/1000)%30); if(remain<5) await sleep((remain+1)*1000); const code=new OTPAuth.TOTP({algorithm:'SHA1',digits:6,period:30,secret:sec.replace(/\s/g,'')}).generate(); await page.locator(s.mfaCode).fill(code); await page.locator(s.mfaValidate).click(); await sleep(1500); continue; }
   if(stage==='EMAIL_MFA') { const code=await waitForEmailOtp(site.emailMfa,startedAt,Number(process.env.EMAIL_OTP_TIMEOUT_MS||120000)); await page.locator(s.mfaCode).fill(code); await page.locator(s.mfaValidate).click(); await sleep(1500); continue; }
   if(await visible(page.locator(s.dashboard),5000)) { result.status=Date.now()-started>Number(process.env.SLOW_THRESHOLD_MS||20000)?'SLOW':'UP'; result.stage='DASHBOARD'; break; }
   throw new Error(`UNKNOWN_PAGE:${new URL(page.url()).pathname}`);
  }
  if(result.status==='DOWN' && result.stage!=='DASHBOARD') throw new Error('DASHBOARD_NOT_REACHED');
 } catch(e){ result.error=e.message; if(page){ result.finalUrl=page.url(); const f=path.join(__dirname,'..','screenshots',`${site.id}-${Date.now()}.png`); await page.screenshot({path:f,fullPage:true}).catch(()=>{}); } await sendTeams('eTrade monitor failure',{Company:site.name,Status:e.message,Stage:stage,'Lagos time':lagos()},'attention').catch(()=>{}); }
 finally { result.completedAt=new Date().toISOString(); result.durationMs=Date.now()-started; result.finalUrl=result.finalUrl||(page?page.url():''); db.save(result); if(context)await context.close(); console.log(`${site.name}: ${result.status} ${result.error||''}`); }
}
(async()=>{ const browser=await chromium.launch({headless:String(process.env.HEADLESS).toLowerCase()!=='false'}); for(const site of config.sites.filter(s=>s.enabled)){ await runSite(browser,site); await sleep(30000); } await browser.close(); })().catch(e=>{console.error(e);process.exit(1);});