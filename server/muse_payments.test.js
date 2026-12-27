const test=require('node:test'); const assert=require('node:assert'); const crypto=require('crypto');
const m=require('./muse_payments');
test('canonical ordena chaves',()=>assert.equal(m.canonical({b:1,a:{d:2,c:3}}),'{"a":{"c":3,"d":2},"b":1}'));
test('assinatura falsa e payload velho recusados',()=>{
 const p={version:1,issuedAt:new Date().toISOString(),nonce:'x',commands:[]};
 assert.equal(m.verifySignedPayload(p,Buffer.from('fake').toString('base64')),false);
 assert.equal(m.verifySignedPayload({...p,issuedAt:new Date(Date.now()-600000).toISOString()},'AAAA'),false);
});
