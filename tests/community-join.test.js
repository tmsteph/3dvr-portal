import fs from "node:fs"; import assert from "node:assert";
const h=fs.readFileSync("community/index.html","utf8");
for(const t of ["Get my free site, instantly","../free-page/","Daily Check-in","Threadripper PRO","Stagehand cards","does not guarantee income","../crm/"]) assert(h.includes(t),t);
assert(!/619-|@gmail|@icloud/.test(h),"no private contact data");
console.log("community join ok");
