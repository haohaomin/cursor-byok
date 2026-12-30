import assert from "node:assert/strict";
import { test } from "node:test";
import { firstMatchingComboOption, matchingComboOptions } from "../src/shared/ui/comboOptions.ts";

const original = (options, value) => {
  const query = value.trim().toLocaleLowerCase();
  return options.filter(option => !query || option.toLocaleLowerCase().includes(query));
};
const compare = (options, value) => {
  const expected = original(options, value);
  assert.deepEqual(matchingComboOptions(options, value), expected);
  assert.strictEqual(firstMatchingComboOption(options, value), expected[0]);
};
test("first match preserves exact original search and complete order, including empty, duplicates and Unicode", () => {
  const catalogue = Object.freeze(["", "ROW-A", "row-b", "ROW-A", " I ", "İstanbul", "Straße", "É", "E\u0301", "Ａ", "尾部", "row-z"]);
  for (const query of ["", " ", "a", " A ", "ROW", "i", "İ", "ß", "ss", "é", "e\u0301", "Ａ", "尾", "missing"]) compare(catalogue, query);
  for (const query of ["", "anything"]) compare(Object.freeze([]), query);
  assert.strictEqual(firstMatchingComboOption(catalogue, ""), "");
  assert.strictEqual(firstMatchingComboOption(catalogue, "missing"), undefined);
  let seed = 0x7c9321;
  const next = n => { seed=(Math.imul(seed,1664525)+1013904223)>>>0; return seed%n; };
  for (let scene=0;scene<100;scene++) {
    const values = Object.freeze(Array.from({length:next(70)}, () => catalogue[next(catalogue.length)]));
    compare(values, catalogue[next(catalogue.length)].slice(0,next(5)));
  }
});
test("first-only lookup visits exactly the first match or the whole legal dense catalogue, never more", () => {
  const N = 2048;
  const values = Object.freeze(Array.from({length:N}, (_,i)=>"row-"+String(i).padStart(4,"0")+
    (i===N-1?"-C":i===0?"-A":i===63?"-B":"-X")));
  const observed = () => {
    let reads=0;
    const options=new Proxy(values,{get(target,key,receiver){
      if(typeof key==="string"&&/^\d+$/.test(key)) reads++;
      return Reflect.get(target,key,receiver);
    }});
    return {options,count:()=>reads};
  };
  for (const [query,wanted] of [["",1],["a",1],["b",64],["c",N],["z",N]]) {
    const old=observed(),candidate=observed(),full=observed();
    const first=original(old.options,query)[0];
    assert.strictEqual(firstMatchingComboOption(candidate.options,query),first);
    assert.deepEqual(matchingComboOptions(full.options,query),original(values,query));
    assert.equal(old.count(),N);
    assert.equal(full.count(),N);
    assert.equal(candidate.count(),wanted);
    // The full result is still required after typing. Compare both operations.
    assert.ok(candidate.count()+full.count()<=old.count()+N);
  }
});
