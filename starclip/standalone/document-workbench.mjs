// Private, owner-supplied document analysis. Inputs are bytes, never paths or
// URLs. Nothing is sent to a provider, written to disk, or executed as a script.
// PDF extraction is optional and uses only a fixed system executable and flags.
import {createHash} from 'node:crypto';
import {constants,accessSync,statSync} from 'node:fs';
import {spawn} from 'node:child_process';

export const DOCUMENT_MAX_BYTES=1024*1024;
export const DOCUMENT_MAX_EXCERPT=4000;
const MAX_ROWS=25000,MAX_COLUMNS=128,MAX_CELLS=250000,MAX_JSON_NODES=100000,MAX_JSON_DEPTH=128;
const PDF_BIN='/usr/bin/pdftotext',PDF_TIMEOUT=5000,PDF_MAX_OUT=1024*1024;
const FORMATS=Object.freeze({txt:'text',md:'markdown',markdown:'markdown',csv:'csv',json:'json',pdf:'pdf'});
const filenamePattern=/^[\p{L}\p{N}][\p{L}\p{N} _().-]{0,127}$/u;
const badText=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const fail=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

function decodeInput(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['filename','content','encoding'].includes(k)))throw fail('Supply exact filename, content and encoding only.');
 const {filename,content,encoding}=input;
 if(typeof filename!=='string'||!filenamePattern.test(filename)||filename.includes('..'))throw fail('Supply a simple document filename, not a path.');
 const ext=filename.split('.').at(-1).toLowerCase(),format=Object.hasOwn(FORMATS,ext)?FORMATS[ext]:null;
 if(!format||!filename.includes('.'))throw fail('Select a .txt, .md, .csv, .json or .pdf document.');
 if(typeof content!=='string'||!['utf8','base64'].includes(encoding))throw fail('Choose utf8 or base64 encoding.');
 if(format==='pdf'&&encoding!=='base64')throw fail('PDF documents require base64 bytes.');
 let bytes;
 if(encoding==='base64'){
  if(content.length>Math.ceil(DOCUMENT_MAX_BYTES/3)*4)throw fail('Document exceeds the 1 MiB input limit.',413);
  // Buffer.from is permissive. Require RFC4648 canonical encoding (including
  // pad bits), so filename/hash refer to exactly the supplied bytes.
  if(content.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(content))throw fail('Invalid base64 bytes.');
  bytes=Buffer.from(content,'base64');
  if(bytes.toString('base64')!==content)throw fail('Non-canonical base64 bytes.');
 }else{
  if(content.length>DOCUMENT_MAX_BYTES||Buffer.byteLength(content,'utf8')>DOCUMENT_MAX_BYTES)throw fail('Document exceeds the 1 MiB input limit.',413);
  if(!content.isWellFormed())throw fail('Invalid UTF-8 input.');
  bytes=Buffer.from(content,'utf8');
 }
 if(bytes.length>DOCUMENT_MAX_BYTES)throw fail('Document exceeds the 1 MiB input limit.',413);
 if(!bytes.length)throw fail('Document is empty.',422);
 return {bytes,filename,format};
}
function decodedText(bytes){
 let text;
 try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes)}catch{throw fail('Document is not valid UTF-8 text.',422);}
 if(badText.test(text))throw fail('Document contains unsupported control characters.',422);
 return text;
}
function excerpt(text){
 // No invocation of tools or rendering markup. Bounded plain untrusted text.
 let end=Math.min(text.length,DOCUMENT_MAX_EXCERPT);
 if(end>0&&end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end--;
 return text.slice(0,end);
}
function label(text){
 // E.g. escaped JSON control characters remain data, not rendering controls.
 const safe=String(text).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,' ');
 return [...safe].slice(0,160).join('');
}
function textStats(text){
 const normalized=text.replace(/\r\n?/g,'\n');
 const lines=normalized.length?normalized.split('\n'):[];if(lines.at(-1)==='')lines.pop();
 let nonEmptyLines=0,longestLine=0;
 for(const line of lines){if(line.trim())nonEmptyLines++;longestLine=Math.max(longestLine,line.length);}
 let words=0,characters=0;for(const _ of normalized.matchAll(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu))words++;for(const _ of text)characters++;
 return {characters,words,lines:lines.length,nonEmptyLines,longestLine};
}
// RFC4180-style parser. Embedded commas, escaped quotes, CRLF/LF and quoted
// newlines are preserved. Non-rectangular rows are rejected rather than silently
// reassigning numbers to the wrong column. Headers are preserved by index.
function parseCsv(text){
 const rows=[];let row=[],field='',state='start',cells=0,ended=false;
 const add=()=>{if(row.length>=MAX_COLUMNS||++cells>MAX_CELLS)throw fail('CSV exceeds column or cell limit.',413);row.push(field);field='';state='start';};
 const endRow=()=>{add();if(rows.length>=MAX_ROWS+1)throw fail('CSV exceeds row limit.',413);rows.push(row);row=[];ended=true;};
 for(let i=0;i<text.length;i++){
  const c=text[i];ended=false;
  if(state==='quoted'){
   if(c==='"'){if(text[i+1]==='"'){field+='"';i++;}else state='afterQuote';}
   else field+=c;
   continue;
  }
  if(c===','){add();continue;}
  if(c==='\r'||c==='\n'){if(c==='\r'&&text[i+1]==='\n')i++;endRow();continue;}
  if(state==='afterQuote')throw fail('Malformed CSV: content after closing quote.',422);
  if(c==='"'){if(state!=='start')throw fail('Malformed CSV: unexpected quote.',422);state='quoted';continue;}
  field+=c;state='plain';
 }
 if(state==='quoted')throw fail('Malformed CSV: unclosed quoted field.',422);
 if(!ended&&(text.length||row.length||field.length||state!=='start'))endRow();
 if(!rows.length||rows[0].every(x=>!x.trim()))throw fail('CSV needs a non-empty header row.',422);
 const width=rows[0].length;
 for(let i=1;i<rows.length;i++)if(rows[i].length!==width)throw fail('Malformed CSV: inconsistent row width at record '+(i+1)+'.',422);
 const headers=rows.shift(),stats=headers.map((header,index)=>({index,header:label(header),empty:0,textValues:0,numericValues:0,min:null,max:null,sum:0,mean:null}));
 for(const data of rows)for(let i=0;i<width;i++){
  const s=stats[i],value=data[i].trim();if(!value){s.empty++;continue;}
  // Accept decimal numeric cells only, not booleans, hex, formulas, currency
  // strings or thousands-separator ambiguities. No spreadsheet evaluation.
  const n=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)?Number(value):NaN;
  if(!Number.isFinite(n)){s.textValues++;continue;}
  s.numericValues++;s.min=s.min===null?n:Math.min(s.min,n);s.max=s.max===null?n:Math.max(s.max,n);
  if(s.sum!==null){const sum=s.sum+n;s.sum=Number.isFinite(sum)?sum:null;}
 }
 for(const s of stats){s.mean=s.numericValues&&s.sum!==null?s.sum/s.numericValues:null;if(!s.numericValues)s.sum=null;}
 return {dataRows:rows.length,columns:width,duplicateHeaders:new Set(headers).size!==headers.length,columnStats:stats};
}
function jsonShape(text){
 let value;try{value=JSON.parse(text)}catch{throw fail('Malformed JSON.',422);}
 const counts={object:0,array:0,string:0,number:0,boolean:0,null:0};let maxDepth=0,nodes=0,nonFiniteNumbers=0;
 const stack=[{value,depth:0}];
 while(stack.length){
  const node=stack.pop(),v=node.value,depth=node.depth;
  if(++nodes>MAX_JSON_NODES||depth>MAX_JSON_DEPTH)throw fail('JSON exceeds structure or nesting limit.',413);
  maxDepth=Math.max(maxDepth,depth);const type=v===null?'null':Array.isArray(v)?'array':typeof v;counts[type]++;
  if(type==='object'||type==='array'){for(const child of Object.values(v))stack.push({value:child,depth:depth+1});}
  if(type==='number'&&!Number.isFinite(v))nonFiniteNumbers++;
 }
 const rootType=value===null?'null':Array.isArray(value)?'array':typeof value;
 return {rootType,nodes,maxDepth,counts,nonFiniteNumbers,topLevelElements:rootType==='array'?value.length:null,topLevelKeys:rootType==='object'?Object.keys(value).slice(0,128).map(label):[]};
}
export function pdfExtractionAvailable(){
 // No PATH lookups, no environment override, no auto-install. Availability is
 // local executable access, not a promise that a particular PDF can parse.
 try{if(!statSync(PDF_BIN).isFile())return false;accessSync(PDF_BIN,constants.X_OK);return true;}catch{return false;}
}
function extractPdf(bytes){
 if(!bytes.subarray(0,5).equals(Buffer.from('%PDF-')))throw fail('Document does not have a PDF signature.',422);
 if(!pdfExtractionAvailable())throw fail('Local PDF text extraction unavailable (pdftotext is not installed).',503);
 return new Promise((resolve,reject)=>{
  let child;try{child=spawn(PDF_BIN,['-enc','UTF-8','-nopgbrk','-','-'],{cwd:'/tmp',env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8',HOME:'/nonexistent'},shell:false,stdio:['pipe','pipe','pipe'],windowsHide:true});}
  catch{reject(fail('Local PDF extractor cannot start.',503));return;}
  let done=false,chunks=[],size=0;
  const finish=(error,text)=>{if(done)return;done=true;clearTimeout(timer);if(error){child.kill('SIGKILL');reject(error);}else resolve(text);};
  const timer=setTimeout(()=>finish(fail('PDF extraction exceeded local time limit.',422)),PDF_TIMEOUT);
  child.stdout.on('data',chunk=>{if(done)return;size+=chunk.length;if(size>PDF_MAX_OUT){finish(fail('Extracted text exceeds local output limit.',413));return;}chunks.push(chunk);});
  // Drain errors without returning raw decoder messages or private content.
  child.stderr.on('data',()=>{});
  child.stdin.on('error',()=>{});
  child.on('error',()=>finish(fail('Local PDF extractor unavailable.',503)));
  child.on('close',code=>{if(done)return;if(code!==0){finish(fail('PDF could not be decoded; encrypted or damaged files are unsupported.',422));return;}
   try{const output=decodedText(Buffer.concat(chunks));if(!output.trim())throw fail('No extractable text was found. Scanned or image-only PDFs require OCR, not provided.',422);finish(null,output);}catch(e){finish(e);}
  });
  child.stdin.end(bytes);
 });
}

export async function prepareDocumentAnalysis(input){
 const {bytes,filename,format}=decodeInput(input);let text,stats;
 const limitations=['Owner-supplied local input only. No model analysis, external requests or execution of content.'];
 if(format==='pdf'){text=await extractPdf(bytes);stats=textStats(text);limitations.push('Extracted PDF text only; OCR, layout, tables, images and page fidelity are not verified.');}
 else{
  text=decodedText(bytes);
  if(format==='csv'){stats=parseCsv(text);limitations.push('First record is treated as headers; numeric summaries use finite decimal cells only. Mixed-type columns are counted, not coerced. Sums may be null on overflow.');}
  else if(format==='json'){stats=jsonShape(text);limitations.push('Parsed JSON structure only; duplicate keys have standard JSON.parse semantics. No schema validation or code evaluation.');}
  else{stats=textStats(text);if(format==='markdown'){stats.headingLines=text.split(/\r\n?|\n/).filter(x=>/^ {0,3}#{1,6}(?:\s|$)/.test(x)).length;limitations.push('Markdown heading-line count only; markup, HTML and embedded links are not rendered or fetched.');}else limitations.push('Word and line counts are descriptive, not linguistic analysis.');}
 }
 const preview=excerpt(text);
 return {version:1,source:{filename,bytes:bytes.length,sha256:hash(bytes)},format,stats,excerpt:preview,excerptTruncated:preview.length<text.length,limitations,execution:{kind:'local',providerCalled:false,externalRequests:false,costMicros:0}};
}
