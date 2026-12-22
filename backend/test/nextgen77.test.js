const test=require('node:test'),a=require('node:assert/strict');
const {grade,pack,keys}=require('../src/lib/nextgen77Course');
test('NextGen77 locks incomplete exams and excludes answer keys',()=>{
 a.equal(keys.length,12);
 a.equal(pack(11).exam,null);
 a.equal(pack(12).exam.length,12);
 a.ok(!JSON.stringify(pack(12)).includes('"key"'));
 const answers=[0,1,0,1,2,2,0,1,2,1,0,2];
 a.equal(grade(answers,11),null);
 a.equal(grade([],12),null);
 a.equal(grade([...answers.slice(1),4],12),null);
 a.equal(grade(answers,12).score,12);
 answers.splice(0,2,2,2);
 a.deepEqual(grade(answers,12),{score:10,pass:true});
 answers[2]=1;
 a.deepEqual(grade(answers,12),{score:9,pass:false});
});
