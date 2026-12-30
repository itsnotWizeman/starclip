import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {prepareDocumentAnalysis,pdfExtractionAvailable,DOCUMENT_MAX_BYTES,DOCUMENT_MAX_EXCERPT} from './document-workbench.mjs';
const analyze=(filename,content,encoding='utf8')=>prepareDocumentAnalysis({filename,content,encoding});
test('exact byte digest and Unicode text, CR/LF and Markdown stats',async()=>{
 const content='\ufeff# Café ፊደል\r\n\r\n你好 世界\ntext';
 const a=await analyze('Épreuve.md',content);
 assert.deepEqual(a.source,{filename:'Épreuve.md',bytes:Buffer.byteLength(content),sha256:createHash('sha256').update(content).digest('hex')});
 assert.equal(a.format,'markdown');assert.equal(a.stats.lines,4);assert.equal(a.stats.nonEmptyLines,3);assert.equal(a.stats.words,5);assert.equal(a.stats.headingLines,1);
 assert.deepEqual(a.execution,{kind:'local',providerCalled:false,externalRequests:false,costMicros:0});
 const a2=await analyze('Épreuve.md',Buffer.from(content).toString('base64'),'base64');assert.deepEqual(a2,a);
});
test('real CSV quoted values, comma, escaped quotes, embedded newline and numeric summaries',async()=>{
 const text='Product,Amount,Count,Mixed,Empty\r\n"foo, bar",1.5,2,=SUM(1),\r\n"said ""yes""\nagain",2.5,3,0x10,\r\nlast,-1,4,5,\r\n';
 const a=await analyze('data.csv',text);
 assert.equal(a.stats.dataRows,3);assert.equal(a.stats.columns,5);
 assert.deepEqual(a.stats.columnStats[1],{index:1,header:'Amount',empty:0,textValues:0,numericValues:3,min:-1,max:2.5,sum:3,mean:1});
 assert.equal(a.stats.columnStats[2].sum,9);assert.equal(a.stats.columnStats[3].numericValues,1);assert.equal(a.stats.columnStats[3].textValues,2);assert.equal(a.stats.columnStats[4].empty,3);
 assert.equal(a.stats.columnStats[4].mean,null);
});
test('CSV zero/duplicate headers, empty cells, mixed numbers and overflow not silently coerced',async()=>{
 const a=await analyze('x.csv','A,A,B\n0,,1e308\n2,-3,1e308');
 assert.equal(a.stats.duplicateHeaders,true);assert.equal(a.stats.columnStats[0].sum,2);
 assert.equal(a.stats.columnStats[1].min,-3);assert.equal(a.stats.columnStats[1].empty,1);
 assert.equal(a.stats.columnStats[2].sum,null);assert.equal(a.stats.columnStats[2].mean,null);
});
test('malformed CSV rejects unclosed quote, embedded unquoted quote, trailing junk, wrong width and blank header',async()=>{
 for(const x of ['a,b\n"a,b','a,b\na"x,2','a,b\n"x"y,2','a,b\nx',' , \n1,2'])await assert.rejects(analyze('x.csv',x),e=>e.statusCode===422);
});
test('JSON structural statistics, depth and hostile keys are data not objects to merge',async()=>{
 const a=await analyze('data.json','{"__proto__":{"polluted":true},"array":[1,null,"x"],"number":1e308}');
 assert.equal(a.stats.rootType,'object');assert.equal(a.stats.nodes,8);assert.equal(a.stats.maxDepth,2);assert.equal(a.stats.counts.array,1);
 assert.equal(a.stats.counts.boolean,1);assert.equal(a.stats.counts.number,2);assert.equal({}.polluted,undefined);
 await assert.rejects(analyze('x.json','[1,]'),e=>e.statusCode===422);
 await assert.rejects(analyze('x.json','['.repeat(130)+'0'+']'.repeat(130)),e=>e.statusCode===413);
});
test('strict input rejects paths, malformed or noncanonical base64, controls, unsupported types, extra fields and oversize',async()=>{
 for(const [name,value,encoding] of [
  ['../secret.txt','x','utf8'],['/tmp/secret.txt','x','utf8'],['file.exe','x','utf8'],['file.txt','eB==','base64'],['file.txt','eA','base64'],
  ['file.txt','eA==\n','base64'],['file.txt','\ud800','utf8'],['file.txt','x\u0000','utf8'],['file.txt','//8=','base64'],
  ['file.pdf','%PDF-','utf8']
 ])await assert.rejects(analyze(name,value,encoding),e=>[400,422].includes(e.statusCode));
 await assert.rejects(prepareDocumentAnalysis({filename:'test.txt',content:'a',encoding:'utf8',path:'/etc/passwd'}),e=>e.statusCode===400);
 await assert.rejects(analyze('file.txt','a'.repeat(DOCUMENT_MAX_BYTES+1)),e=>e.statusCode===413);
 await assert.rejects(analyze('file.txt',Buffer.alloc(DOCUMENT_MAX_BYTES+1).toString('base64'),'base64'),e=>e.statusCode===413);
});
test('excerpt bound is UTF-16-safe and exact max input accepted',async()=>{
 const a=await analyze('x.txt','a'.repeat(DOCUMENT_MAX_EXCERPT-1)+'😀'+'b'.repeat(40));
 assert.equal(a.excerpt.length,DOCUMENT_MAX_EXCERPT-1);assert.equal(a.excerptTruncated,true);assert(a.excerpt.isWellFormed());
 const max=await analyze('x.txt',' '.repeat(DOCUMENT_MAX_BYTES));assert.equal(max.source.bytes,DOCUMENT_MAX_BYTES);
});
function tinyPdf(){
 const chunks=['%PDF-1.4\n'];let length=Buffer.byteLength(chunks[0]),offsets=[0];
 const stream='BT /F1 12 Tf 10 10 Td (Private PDF test) Tj ET';
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 80] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`];
 for(let i=0;i<objects.length;i++){offsets.push(length);const chunk=`${i+1} 0 obj\n${objects[i]}\nendobj\n`;chunks.push(chunk);length+=Buffer.byteLength(chunk);}
 const xref='xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(x=>String(x).padStart(10,'0')+' 00000 n \n').join('')+`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`;
 return Buffer.from(chunks.join('')+xref).toString('base64');
}
test('PDF extraction is actually local if executable is present; otherwise explicit unavailable',async()=>{
 const body=tinyPdf();
 if(!pdfExtractionAvailable()){await assert.rejects(analyze('x.pdf',body,'base64'),e=>e.statusCode===503);return;}
 const a=await analyze('x.pdf',body,'base64');
 assert.equal(a.format,'pdf');assert.match(a.excerpt,/Private PDF test/);assert.equal(a.execution.providerCalled,false);assert(a.limitations.some(x=>x.includes('OCR')));
 await assert.rejects(analyze('x.pdf',Buffer.from('%PDF-1.4 broken').toString('base64'),'base64'),e=>e.statusCode===422);
});
