import { createHmac } from 'node:crypto';
import { amountInPaise, gatewayPaymentMatches, signatureMatches } from '../src/modules/payments/payment-core';
describe('payment integrity helpers',()=>{
  test('converts stored decimal strings to exact integer paise',()=>{
    expect(amountInPaise('850.50')).toBe(85050);
    expect(amountInPaise('0.01')).toBe(1);
    expect(amountInPaise('1000000')).toBe(100000000);
    for(const value of ['0','-2','2.001','NaN','1000000.01'])expect(()=>amountInPaise(value)).toThrow();
  });
  test('authenticates exact raw bytes and rejects forged signatures',()=>{
    const raw=Buffer.from('{"event":"payment.captured"}');
    const sig=createHmac('sha256','test-secret').update(raw).digest('hex');
    expect(signatureMatches('test-secret',raw,sig)).toBe(true);
    expect(signatureMatches('wrong',raw,sig)).toBe(false);
    expect(signatureMatches('test-secret',Buffer.concat([raw,Buffer.from(' ')]),sig)).toBe(false);
    expect(signatureMatches('test-secret',raw,'x')).toBe(false);
  });
  test('requires captured amount, currency and order; checks refund range',()=>{
    const good={id:'pay_test',order_id:'order_test',amount:85050,currency:'INR',status:'captured',amount_refunded:0};
    expect(gatewayPaymentMatches(good,'order_test',85050)).toBe(true);
    for(const change of [{status:'authorized'},{order_id:'order_other'},{amount:1},{currency:'USD'},{amount_refunded:-1},{amount_refunded:85051}])expect(gatewayPaymentMatches({...good,...change},'order_test',85050)).toBe(false);
    expect(gatewayPaymentMatches({...good,status:'refunded',amount_refunded:85050},'order_test',85050)).toBe(true);
  });
});
