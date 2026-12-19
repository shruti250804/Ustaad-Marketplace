/** Uses Twilio Verify REST directly. No SDK or new runtime packages needed. */
export class TwilioVerify {
  private readonly base: string;
  private readonly authorization: string;

  constructor(accountSid:string,token:string,private readonly serviceSid:string) {
    this.base="https://verify.twilio.com/v2/Services/"+serviceSid;
    this.authorization="Basic "+Buffer.from(accountSid+":"+token).toString("base64");
  }

  private request(path:string,fields:Record<string,string>) {
    return fetch(this.base+"/"+path,{
      method:"POST",
      headers:{"content-type":"application/x-www-form-urlencoded",authorization:this.authorization},
      body:new URLSearchParams(fields),
      signal:AbortSignal.timeout(10000)
    });
  }

  async start(phone:string): Promise<string> {
    const r=await this.request("Verifications",{To:phone,Channel:"sms"});
    if(!r.ok) throw Error("Verify start failed");
    const d=await r.json();
    if(d.status!=="pending" || d.to!==phone || d.service_sid!==this.serviceSid || !/^VE[a-f0-9]{32}$/i.test(d.sid||"")) throw Error("Unexpected Verify response");
    return d.sid;
  }

  async check(sid:string,phone:string,code:string): Promise<boolean> {
    const r=await this.request("VerificationCheck",{VerificationSid:sid,Code:code});
    // Twilio deletes expired or previously approved verification resources.
    if(r.status===404) return false;
    if(!r.ok) throw Error("Verify check failed");
    const d=await r.json();
    return d.status==="approved"&&d.sid===sid&&d.to===phone&&d.service_sid===this.serviceSid;
  }
}
