import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import { Math as WordMath } from 'docx/math';
import { makeWordMathRun } from '../src/exam-docx-generator.ts';
import { DOMParser } from '@xmldom/xmldom';
import { inspectScientificDocx, convertOmmlToLatex } from '../src/word-omml-reader.js';
import {
    verifyImportedWordQuestions,
    checkWordImportBeforeSave,
    validateScientificLatexForImport,
    correctImportedWordEquation,
    collectWordImportAnswerContinuation,
    getQuestionImportBlockingReasons,
    recalculateWordImportVerification,
    buildWordImportResultRows
} from '../src/word-import-verification.js';
import { generateWordImportResultExcel } from '../src/exam-excel-generator.ts';
import * as XLSX from 'xlsx';

const pre='<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '+
    'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" '+
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '+
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body>';
const post='</w:body></w:document>';
const p = t => '<w:p><w:r><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
const eqFraction='<m:oMath><m:f>'+
    '<m:num><m:e><m:r><m:t>f(x+h)-f(x)</m:t></m:r></m:e></m:num>'+
    '<m:den><m:e><m:r><m:t>h</m:t></m:r></m:e></m:den>'+
    '</m:f></m:oMath>';
const eqMatrix='<m:oMath><m:m>'+
    '<m:mr><m:e><m:r><m:t>1</m:t></m:r></m:e><m:e><m:r><m:t>2</m:t></m:r></m:e></m:mr>'+
    '<m:mr><m:e><m:r><m:t>3</m:t></m:r></m:e><m:e><m:r><m:t>4</m:t></m:r></m:e></m:mr>'+
    '</m:m></m:oMath>';
const prefix='<w:p><w:r><w:t>Câu 1: [BÀI 1][NB][TL] Tính </w:t></w:r>';
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==';
async function fixture(parts, options={}) {
    const zip=new JSZip();
    zip.file('word/document.xml',pre+parts+post);
    if(options.images) {
        zip.file('word/_rels/document.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+
            '<Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/tiny.png"/></Relationships>');
        zip.file('word/media/tiny.png',png,{base64:true});
    }
    return zip.generateAsync({type:'uint8array'});
}
test('Direct OOXML reader preserves denominator, order, superscript and matrix',async()=>{
    const data=await fixture(prefix+eqFraction+'<w:r><w:t>?</w:t></w:r></w:p>'+
        p('Đáp án: h')+
        '<w:p>'+eqMatrix+'</w:p>');
    const result=await inspectScientificDocx(data);
    assert.equal(result.formulas.length,2);
    assert.equal(result.issues.length,0);
    assert.match(result.formulas[0].latex,/\\frac\{f\(x\+h\)-f\(x\)\}\{h\}/);
    assert.match(result.formulas[1].latex,/\\begin\{matrix\}1 & 2 \\\\ 3 & 4\\end\{matrix\}/);
    assert.equal(result.lines.length,3);
    assert.ok(result.lines[0].text.includes('__WMATH_000001__'));
    assert.ok(result.lines[2].text.includes('__WMATH_000002__'));
    assert.ok(!result.lines[0].text.includes('__WMATH_000002__'));
});
test('Word Equation becomes verified LaTeX in questions; source OMML stays available for audit',async()=>{
    const report=await inspectScientificDocx(await fixture(prefix+eqFraction+'</w:p>'+p('Đáp án: A')));
    const q={id:'question0001',type:'TL',level:'NB',lesson:'BÀI 1',
        content:report.lines[0].text.replace(/^Câu 1: \[BÀI 1\]\[NB\]\[TL\]/,'').trim(),answer:'A',options:{}};
    const audited=verifyImportedWordQuestions([q],report);
    assert.equal(audited.questions.length,1);
    assert.equal(audited.stats.totalFormulaObjects,1);
    assert.equal(audited.stats.verifiedFormulaObjects,1);
    assert.ok(audited.questions[0].content.includes('$\\frac{'));
    assert.ok(!audited.questions[0].content.includes('__WMATH_'));
    assert.match(audited.questions[0].__wordFormulaSources[0].sourceOmml,/<m:f>/);
    assert.ok(checkWordImportBeforeSave(audited.questions,audited.documentIssues).ok);
});
test('Unsupported OMML is held for review, never silently converted or dropped',async()=>{
    const unsupported='<m:oMath><m:phant><m:e><m:r><m:t>x</m:t></m:r></m:e></m:phant></m:oMath>';
    const report=await inspectScientificDocx(await fixture(prefix+unsupported+'</w:p>'+p('Đáp án: A')));
    assert.equal(report.formulas.length,1);
    assert.equal(report.formulas[0].status,'review');
    const q={id:'question0002',type:'TL',level:'NB',lesson:'BÀI 1',content:report.lines[0].text,answer:'A'};
    const reviewed=verifyImportedWordQuestions([q],report);
    assert.equal(reviewed.questions[0].__wordImportIssues.length,1);
    assert.equal(reviewed.stats.pendingQuestions,1);
    const fail=checkWordImportBeforeSave(reviewed.questions,reviewed.documentIssues);
    assert.equal(fail.ok,false);
    assert.ok(fail.errors.some(error=>error.includes('Word chưa chuyển đổi')));
});
test('Unsupported embedded equation or source error cannot be silently approved',async()=>{
    const ole='<w:p><w:object><o:OLEObject xmlns:o="urn:schemas-microsoft-com:office:office" ProgID="Equation.3" /></w:object></w:p>';
    const report=await inspectScientificDocx(await fixture(p('Câu 1: [BÀI 1][NB][TL]')+ole+p('Đáp án: A')));
    assert.equal(report.formulas[0].sourceType,'embedded');
    assert.equal(report.formulas[0].status,'review');
    assert.ok(report.lines.some(x=>x.text.includes('__WMATH_')));
});
test('Inline formatted superscript/subscript stays in original order, not OCR or guessed chemistry',async()=>{
    const markup='<w:p><w:r><w:t>H</w:t></w:r><w:r><w:rPr>'+
        '<w:vertAlign w:val="subscript"/></w:rPr><w:t>2</w:t></w:r><w:r><w:t>O</w:t></w:r></w:p>';
    const report=await inspectScientificDocx(await fixture(markup));
    assert.equal(report.lines[0].text,'H<sub>2</sub>O');
});
test('Embedded image relationship resolves exact raster bytes; two images flag a document blocker',async()=>{
    const image='<w:drawing><a:blip r:embed="rId8"/></w:drawing>';
    const report=await inspectScientificDocx(await fixture('<w:p>'+image+'</w:p>',{images:true}));
    assert.match(report.lines[0].image,/^data:image\/png;base64,/);
    assert.equal(report.imageCount,1);
    const duplicate=await inspectScientificDocx(await fixture('<w:p>'+image+image+'</w:p>',{images:true}));
    assert.ok(duplicate.issues.some(i=>i.kind==='image'));
    assert.equal(duplicate.lines[0].images.length,2);
});
test('Chemistry and scientific units validate with Word-native editor even when KaTeX lacks mhchem',()=>{
    assert.equal(validateScientificLatexForImport('\\ce{H2SO4}').ok,true);
    assert.equal(validateScientificLatexForImport('\\ce{2H2 + O2 -> 2H2O}').ok,true);
    assert.equal(validateScientificLatexForImport('\\ce{SO4^{2-}}').ok,true);
    assert.equal(validateScientificLatexForImport('\\pu{123 kJ*mol-1}').ok,true);
    assert.equal(validateScientificLatexForImport('\\ce{H2O').ok,false);
});

test('Multiline TL answer collector retains following paragraphs and formula tokens until next question',()=>{
    const lines=[
        {text:'Đáp án:',image:''},
        {text:'- Bước 1: Lập luận.',image:''},
        {text:'- Công thức: __WMATH_000093__',image:''},
        {text:'- Kết luận: đúng.',image:''},
        {text:'Câu 20: [BÀI 2][TH][TL] Câu tiếp theo',image:''}
    ];
    const result=collectWordImportAnswerContinuation(lines,0,'TL','');
    assert.equal(result.answer,'- Bước 1: Lập luận.\n- Công thức: __WMATH_000093__\n- Kết luận: đúng.');
    assert.equal(result.nextIndex,4);
    assert.match(result.answer,/__WMATH_000093__/);
});
test('Single-line 4-1 answer collector does not consume the next question',()=>{
    const lines=[
        {text:'Đáp án: B',image:''},
        {text:'Câu 2: [BÀI 1][NB][4-1] Câu tiếp theo',image:''}
    ];
    const result=collectWordImportAnswerContinuation(lines,0,'4-1','B');
    assert.equal(result.answer,'B');
    assert.equal(result.nextIndex,1);
});

test('Malformed formulas and invalid question fields fail strict gate',()=>{
    assert.equal(validateScientificLatexForImport('\\frac{f(x+h)-f(x)}').ok,false);
    assert.equal(validateScientificLatexForImport('\\frac{f(x+h)-f(x)}{h}').ok,true);
    const q={id:'question003',type:'INVALID',level:'NB',content:'Tính $\\frac{a}$',answer:'A'};
    const result=checkWordImportBeforeSave([q],[]);
    assert.equal(result.ok,false);
    assert.ok(result.errors.some(x=>/phân loại/.test(x)));
});
test('DOCX without document.xml and oversized file fail closed',async()=>{
    const zipped=new JSZip();zipped.file('foo.txt','bar');
    await assert.rejects(inspectScientificDocx(await zipped.generateAsync({type:'uint8array'})),/document.xml/);
    await assert.rejects(inspectScientificDocx(new Uint8Array(24*1024*1024+1)),/24 MB/);
});
test('Word import main path uses verified direct-XML strategy and no legacy count-success path',async()=>{
    const fs=await import('node:fs');
    const code=fs.readFileSync('src/main.js','utf8');
    for(const term of ['inspectScientificDocx(arrayBuffer)','verifyImportedWordQuestions(parsedQuestions,documentReport)',
        'checkWordImportBeforeSave(', '/api/questions/import-word','wordImportFileMeta.sourceSha256']){
        assert.ok(code.includes(term),'Missing Word import integration '+term);
    }
    const section=code.slice(code.indexOf('async function finalizeImport()'),code.indexOf('function parseQuestionsFromObjects(lines'));
    assert.ok(!section.includes('questions.push(...pendingImportQuestions)'));
    assert.ok(!section.includes('saveQuestionsToDB(pendingImportQuestions)'));
});


test('Real editable Word Equation generated by our exporter round-trips back to verified LaTeX',async()=>{
    const cases=[
        '\\frac{x+1}{2}',
        '\\sqrt{x^2+y^2}',
        'x_1^2',
        '\\int_0^1 x^2\\,dx',
        '\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}',
        '\\begin{aligned}U&=IR\\\\P&=UI\\end{aligned}',
        '\\ce{H2SO4}',
        '\\ce{SO4^{2-}}'
    ];
    const paragraphs=[];
    const supported=[];
    for(let i=0;i<cases.length;i++){
        const m=makeWordMathRun(cases[i]);
        if(!(m instanceof WordMath))continue;
        supported.push(cases[i]);
        paragraphs.push(new Paragraph({
            children:[new TextRun({text:'Câu '+(i+1)+': [BÀI 1][NB][TL] Tính '}),m]
        }));
        paragraphs.push(new Paragraph({text:'Đáp án: 1'}));
    }
    assert.ok(supported.length>=6,'Must support at least six representative editable formula types');
    const doc=new Document({sections:[{children:paragraphs}]});
    const file=await Packer.toBlob(doc);
    const result=await inspectScientificDocx(new Uint8Array(await file.arrayBuffer()));
    assert.equal(result.formulas.length,supported.length);
    assert.ok(result.formulas.every(f=>f.originalOmml.includes('oMath')),'Never flatten native Office Math to text');
    const unresolved=result.formulas.filter(f=>f.status!=='parsed').map(f=>f.reason);
    assert.deepEqual(unresolved,[], 'Unsupported exported OMML blocks: '+unresolved.join('; '));
    for(const f of result.formulas) {
        const v=validateScientificLatexForImport(f.latex);
        assert.ok(v.ok,'OMML reverse conversion not verified: '+f.latex+' ('+v.reason+')');
    }
});


test('Single inline image on stem, single option, or answer is accurately recognized across modes; multi-option inline image and automatic list numbering remain blockers',async()=>{
  const { parseWordUnderlinedOptionLines, parseWordBoldOptionLines } = await import('../src/word-underline-answers.js');
  const image='<w:drawing><a:blip r:embed="rId8"/></w:drawing>';
  const allowedReport=await inspectScientificDocx(await fixture(
    '<w:p><w:r><w:t>Câu 1: [BÀI 1][NB][4-1] Cho hình vẽ bên </w:t></w:r>'+image+'</w:p>'+
    '<w:p><w:r><w:t>A. Phương án A </w:t></w:r>'+image+'</w:p>'+
    '<w:p><w:r><w:rPr><w:u w:val="single"/><w:b/></w:rPr><w:t>B.</w:t></w:r><w:r><w:t> </w:t></w:r>'+image+'</w:p>'+
    '<w:p><w:r><w:t>C. Phương án C</w:t></w:r></w:p>'+
    '<w:p><w:r><w:t>D. Phương án D</w:t></w:r></w:p>',
    {images:true}
  ));
  assert.equal(allowedReport.issues.filter(i=>i.kind==='image').length,0);
  assert.equal(allowedReport.lines.length,5);
  assert.equal(allowedReport.imageCount,3);
  assert.match(allowedReport.lines[0].image,/^data:image\/png;base64,/);
  assert.match(allowedReport.lines[1].image,/^data:image\/png;base64,/);
  assert.match(allowedReport.lines[2].image,/^data:image\/png;base64,/);

  for (const parser of [parseWordUnderlinedOptionLines, parseWordBoldOptionLines]) {
    const parsed=parser(allowedReport.lines,1,'4-1');
    assert.deepEqual(parsed.issues,[]);
    assert.deepEqual(parsed.ambiguities,[]);
    assert.deepEqual(parsed.marked,['B']);
    assert.equal(parsed.options.A.text,'Phương án A');
    assert.match(parsed.options.A.image,/^data:image\/png;base64,/);
    assert.equal(parsed.options.B.text,'');
    assert.match(parsed.options.B.image,/^data:image\/png;base64,/);
    const q={
      id:'inline-img-q1',lesson:'BÀI 1',level:'NB',type:'4-1',
      content:'Cho hình vẽ bên',image:allowedReport.lines[0].image,
      answer:parsed.marked[0],
      options:Object.fromEntries(['A','B','C','D'].map(k=>[k,{
        text:parsed.options[k].text.trim()||(parsed.options[k].image?'(Xem hình ảnh)':''),
        image:parsed.options[k].image||''
      }]))
    };
    const verified=verifyImportedWordQuestions([q],allowedReport);
    assert.equal(verified.documentIssues.length,0);
    assert.equal(checkWordImportBeforeSave(verified.questions,verified.documentIssues).ok,true);
  }

  const tlLines=[
    {text:'Đáp án: [[B]]Lời giải chi tiết[[/B]]',image:'data:image/png;base64,'+png},
    {text:'[[U]]Bước 1:[[/U]] Áp dụng định lý.',image:''},
    {text:'Câu 2: [BÀI 1][TH][TL] Câu tiếp theo',image:''}
  ];
  const tlCollected=collectWordImportAnswerContinuation(tlLines,0,'TL','[[B]]Lời giải chi tiết[[/B]]');
  assert.equal(tlCollected.answer,'Lời giải chi tiết\nBước 1: Áp dụng định lý.');
  assert.match(tlCollected.answerImage,/^data:image\/png;base64,/);
  assert.equal(tlCollected.nextIndex,2);

  const cell=inner=>'<w:tc>'+inner+'</w:tc>';
  const row=(a,b)=>'<w:tr>'+cell(a)+cell(b)+'</w:tr>';
  const tableWithImages='<w:tbl>'+
    row('<w:p><w:r><w:t>A. Hình A </w:t></w:r>'+image+'</w:p>',
        '<w:p><w:r><w:rPr><w:u w:val="single"/><w:b/></w:rPr><w:t>B.</w:t></w:r>'+image+'</w:p>')+
    row('<w:p><w:r><w:t>C. Hình C </w:t></w:r>'+image+'</w:p>',
        '<w:p><w:r><w:t>D. Hình D </w:t></w:r>'+image+'</w:p>')+
    '</w:tbl>';
  const tableReport=await inspectScientificDocx(await fixture(
    '<w:p><w:r><w:t>Câu 1: [BÀI 1][NB][4-1] Chọn hình đúng:</w:t></w:r></w:p>'+tableWithImages,
    {images:true}
  ));
  assert.equal(tableReport.issues.length,0);
  assert.equal(tableReport.imageCount,4);
  const tableParsed=parseWordUnderlinedOptionLines(tableReport.lines,1,'4-1');
  assert.deepEqual(tableParsed.issues,[]);
  assert.deepEqual(tableParsed.marked,['B']);
  for(const k of ['A','B','C','D']) assert.match(tableParsed.options[k].image,/^data:image\/png;base64,/);

  // Multiple inline options on ONE line with inline images must now be split accurately without errors
  const multiInlineLineReport=await inspectScientificDocx(await fixture(
    '<w:p><w:r><w:t>Câu 1: [BÀI 1][NB][4-1] Chọn hình đúng </w:t></w:r>'+image+'</w:p>'+
    '<w:p><w:r><w:t xml:space="preserve">A. Hình 1 </w:t></w:r>'+image+'<w:r><w:t xml:space="preserve">   </w:t></w:r><w:r><w:rPr><w:u w:val="single"/><w:b/></w:rPr><w:t>B.</w:t></w:r><w:r><w:t xml:space="preserve"> Hình 2 </w:t></w:r>'+image+'</w:p>'+
    '<w:p><w:r><w:t xml:space="preserve">C. Hình 3</w:t></w:r><w:r><w:br/></w:r><w:r><w:t xml:space="preserve">D. Hình 4 </w:t></w:r>'+image+'</w:p>',
    {images:true}
  ));
  assert.equal(multiInlineLineReport.issues.length,0);
  assert.equal(multiInlineLineReport.imageCount,4);
  for (const parser of [parseWordUnderlinedOptionLines, parseWordBoldOptionLines]) {
    const parsed=parser(multiInlineLineReport.lines,1,'4-1');
    assert.deepEqual(parsed.issues,[]);
    assert.deepEqual(parsed.marked,['B']);
    assert.equal(parsed.options.A.text,'Hình 1');
    assert.match(parsed.options.A.image,/^data:image\/png;base64,/);
    assert.equal(parsed.options.B.text,'Hình 2');
    assert.match(parsed.options.B.image,/^data:image\/png;base64,/);
    assert.equal(parsed.options.C.text,'Hình 3');
    assert.equal(parsed.options.C.image,'');
    assert.equal(parsed.options.D.text,'Hình 4');
    assert.match(parsed.options.D.image,/^data:image\/png;base64,/);
  }

  // Zero-space and single-space inline images across split styled runs (e.g. A.[Ảnh A]<u>B</u>.[Ảnh B])
  const tightInlineReport=await inspectScientificDocx(await fixture(
    '<w:p><w:r><w:t>Câu 1: [BÀI 1][NB][4-1] Chọn hình </w:t></w:r>'+image+
    '<w:r><w:t xml:space="preserve">  A.</w:t></w:r>'+image+
    '<w:r><w:rPr><w:u w:val="single"/><w:b/></w:rPr><w:t>B</w:t></w:r><w:r><w:t>.</w:t></w:r>'+image+
    '<w:r><w:t xml:space="preserve"> C.</w:t></w:r>'+image+
    '<w:r><w:t xml:space="preserve"> D.</w:t></w:r>'+image+
    '<w:r><w:t xml:space="preserve"> Đáp án: B</w:t></w:r></w:p>',
    {images:true}
  ));
  assert.equal(tightInlineReport.issues.length,0);
  assert.equal(tightInlineReport.imageCount,5);
  assert.equal(tightInlineReport.lines.length,6);
  assert.match(tightInlineReport.lines[0].text,/^Câu 1:/);
  assert.match(tightInlineReport.lines[0].image,/^data:image\/png;base64,/);
  assert.equal(tightInlineReport.lines[5].text,'Đáp án: B');
  for (const parser of [parseWordUnderlinedOptionLines, parseWordBoldOptionLines]) {
    const parsed=parser(tightInlineReport.lines,1,'4-1');
    assert.deepEqual(parsed.issues,[]);
    assert.deepEqual(parsed.marked,['B']);
    for(const k of ['A','B','C','D']) assert.match(parsed.options[k].image,/^data:image\/png;base64,/);
  }

  // Side-by-side 2-column layout table [Câu hỏi | Hình ảnh] is also allowed cleanly
  const sideBySideTable='<w:tbl><w:tr>'+
    cell('<w:p><w:r><w:t>Câu 1: [BÀI 1][NB][4-1] Quan sát hình bên:</w:t></w:r></w:p>')+
    cell('<w:p>'+image+'</w:p>')+
    '</w:tr></w:tbl>';
  const sideBySideReport=await inspectScientificDocx(await fixture(sideBySideTable,{images:true}));
  assert.equal(sideBySideReport.issues.length,0);
  assert.equal(sideBySideReport.lines.length,1);
  assert.match(sideBySideReport.lines[0].image,/^data:image\/png;base64,/);

  // Two images inside a single option AND automatic list numbering remain blockers
  const blockedReport=await inspectScientificDocx(await fixture(
    '<w:p><w:r><w:t>A. Hình 1 </w:t></w:r>'+image+image+'</w:p>'+
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>A.</w:t></w:r></w:p>',
    {images:true}
  ));
  assert.ok(blockedReport.issues.some(i=>i.kind==='image'));
  assert.ok(blockedReport.issues.some(i=>i.kind==='numbering'));
});


test('Manual correction must retain one-to-one OMML provenance; deleting formula is never an approval',async()=>{
    const bad='<m:oMath><m:phant><m:e><m:r><m:t>x</m:t></m:r></m:e></m:phant></m:oMath>';
    const report=await inspectScientificDocx(await fixture(prefix+bad+'</w:p>'+p('Đáp án: A')));
    const q={id:'source000011',type:'TL',level:'NB',lesson:'BÀI 1',content:report.lines[0].text,answer:'A'};
    const item=verifyImportedWordQuestions([q],report).questions[0];
    assert.equal(checkWordImportBeforeSave([item],[]).ok,false);
    // A malicious or mistaken review may not remove the formula silently.
    item.content=item.content.replace('__WMATH_000001__','');
    item.__wordReviewed=true;
    assert.equal(checkWordImportBeforeSave([item],[]).ok,false);
    item.content=report.lines[0].text;
    const fixed=correctImportedWordEquation(item,'__WMATH_000001__','\\frac{x+1}{h}');
    assert.equal(fixed.__wordFormulaSources[0].status,'manual_verified');
    assert.equal(fixed.__wordFormulaSources[0].latex,'\\frac{x+1}{h}');
    assert.ok(fixed.content.includes('$\\frac{x+1}{h}$'));
    assert.match(fixed.__wordFormulaSources[0].sourceOmml,/<m:phant>/);
    assert.deepEqual(fixed.__wordImportIssues,[]);
    assert.equal(checkWordImportBeforeSave([fixed],[]).ok,true);
    fixed.content=fixed.content.replace('frac','sqrt');
    assert.equal(checkWordImportBeforeSave([fixed],[]).ok,false);
});


test('A single original Word Equation cannot be silently duplicated across separate questions',async()=>{
 const report=await inspectScientificDocx(await fixture(prefix+eqFraction+'</w:p>'+p('Đáp án: A')));
 const token=report.formulas[0].token;
 const questions=[
   {id:'record001',type:'TL',level:'NB',lesson:'BÀI 1',content:token,answer:'A'},
   {id:'record002',type:'TL',level:'NB',lesson:'BÀI 1',content:token,answer:'A'}
 ];
 const res=verifyImportedWordQuestions(questions,report);
 assert.ok(res.documentIssues.some(x=>x.kind==='structure'));
 assert.equal(checkWordImportBeforeSave(res.questions,res.documentIssues).ok,false);
});


const parsedMath = xml => new DOMParser().parseFromString(
    '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">'+xml+'</m:oMath>',
    'application/xml').documentElement;
const mathRun = text => '<m:r><m:t>'+text+'</m:t></m:r>';
const mathArg = (tag,text) => '<m:'+tag+'>'+mathRun(text)+'</m:'+tag+'>';

test('OOXML omitted operator and separator use integral and vertical bar defaults',()=>{
    // ISO 29500 chr/sepChr defaults: integral for nary; vertical bar for d.
    const integral=convertOmmlToLatex(parsedMath('<m:nary>'+mathArg('sub','0')+
        mathArg('sup','1')+mathArg('e','x')+'</m:nary>'));
    assert.equal(integral,'\\int_{0}^{1} x');
    assert.equal(validateScientificLatexForImport(integral).ok,true);
    assert.equal(convertOmmlToLatex(parsedMath('<m:nary>'+mathArg('e','x')+'</m:nary>')),'\\int x');
    const delimiter=convertOmmlToLatex(parsedMath('<m:d>'+mathArg('e','A')+mathArg('e','B')+'</m:d>'));
    assert.equal(delimiter,'\\left(A|B\\right)');
    assert.equal(validateScientificLatexForImport(delimiter).ok,true);
    // A present CT_Char without val is explicitly empty, not the omitted default.
    assert.equal(convertOmmlToLatex(parsedMath('<m:d><m:dPr><m:begChr/><m:sepChr/></m:dPr>'+
        mathArg('e','A')+mathArg('e','B')+'</m:d>')),'\\left.AB\\right)');
    assert.throws(()=>convertOmmlToLatex(parsedMath('<m:nary><m:naryPr><m:chr/></m:naryPr>'+
        mathArg('e','x')+'</m:nary>')),/chưa được hỗ trợ/);
});

test('Binomial noBar preserves its meaning; a standalone stack cannot become a quotient',async()=>{
    const noBar='<m:f><m:fPr><m:type m:val="noBar"/></m:fPr>'+mathArg('num','n')+
        mathArg('den','k')+'</m:f>';
    const binomial=convertOmmlToLatex(parsedMath('<m:d><m:e>'+noBar+'</m:e></m:d>'));
    assert.equal(binomial,'\\binom{n}{k}');
    assert.equal(validateScientificLatexForImport(binomial).ok,true);
    const report=await inspectScientificDocx(await fixture(prefix+'<m:oMath>'+noBar+'</m:oMath></w:p>'+p('Đáp án: 1')));
    assert.equal(report.formulas[0].status,'review');
    assert.match(report.formulas[0].reason,/noBar/);
    const audited=verifyImportedWordQuestions([{id:'binomial01',type:'TL',level:'NB',lesson:'BÀI 1',
        content:report.lines[0].text,answer:'1',options:{}}],report);
    assert.equal(checkWordImportBeforeSave(audited.questions,audited.documentIssues).ok,false);
});

test('Real Word mixed double-struck runs from reported file keep operators outside mathbb',()=>{
    const setC=parsedMath(
        '<m:r><m:t>C</m:t></m:r>'+
        '<m:r><m:t>={</m:t></m:r>'+
        '<m:r><m:t>x</m:t></m:r>'+
        '<m:r><m:rPr><m:scr m:val="double-struck"/></m:rPr><m:t>∈Z∣-</m:t></m:r>'+
        '<m:r><m:t>2&lt;</m:t></m:r>'+
        '<m:r><m:t>x</m:t></m:r>'+
        '<m:r><m:t>≤3}</m:t></m:r>'
    );
    const naturalPair=parsedMath(
        '<m:r><m:t>x</m:t></m:r>'+
        '<m:r><m:t>,</m:t></m:r>'+
        '<m:r><m:t>y</m:t></m:r>'+
        '<m:r><m:rPr><m:scr m:val="double-struck"/></m:rPr><m:t>∈N</m:t></m:r>'
    );
    const cLatex=convertOmmlToLatex(setC);
    const nLatex=convertOmmlToLatex(naturalPair);
    assert.equal(cLatex,'C=\\{x\\in{}\\mathbb{Z}\\mid{}-2<x\\leq{}3\\}');
    assert.equal(nLatex,'x,y\\in{}\\mathbb{N}');
    assert.equal(validateScientificLatexForImport(cLatex).ok,true);
    assert.equal(validateScientificLatexForImport(nLatex).ok,true);
});

test('Math script runs remain fail-closed for unsupported non-ASCII letters',()=>{
    assert.throws(()=>convertOmmlToLatex(parsedMath(
        '<m:r><m:rPr><m:scr m:val="double-struck"/></m:rPr><m:t>∈α</m:t></m:r>'
    )),/Unicode.*xác minh/);
});

test('Distinct mathematical alphabets and bold vectors survive native Word roundtrip',async()=>{
    const cases=['\\mathbb{R}','\\mathcal{F}','\\mathfrak{g}','\\mathsf{X}','\\mathtt{A}',
        '\\mathbf{v}','\\boldsymbol{v}','\\mathrm{H2O}'];
    for(const latex of cases) {
        const word=makeWordMathRun(latex);
        assert.ok(word instanceof WordMath,'Must create editable Equation: '+latex);
        const file=await Packer.toBlob(new Document({sections:[{children:[
            new Paragraph({children:[new TextRun('Câu 1: [BÀI 1][NB][TL] '),word]}),
            new Paragraph({text:'Đáp án: 1'})
        ]}]}));
        const report=await inspectScientificDocx(new Uint8Array(await file.arrayBuffer()));
        assert.equal(report.formulas.length,1);
        assert.equal(report.formulas[0].status,'parsed',report.formulas[0].reason);
        assert.equal(report.formulas[0].latex,latex,'The alphabet/style carries mathematical meaning');
        assert.equal(validateScientificLatexForImport(report.formulas[0].latex).ok,true);
    }
    assert.throws(()=>convertOmmlToLatex(parsedMath('<m:r><m:rPr><m:scr m:val="double-struck"/>'+
        '<m:sty m:val="bi"/></m:rPr><m:t>R</m:t></m:r>')),/cần xác minh/);
});

test('Group arrows are not braces, and semantic properties without a faithful mapping require review',()=>{
    assert.equal(convertOmmlToLatex(parsedMath('<m:groupChr><m:groupChrPr>'+
        '<m:chr m:val="→"/><m:pos m:val="top"/></m:groupChrPr>'+
        mathArg('e','AB')+'</m:groupChr>')),'\\overrightarrow{AB}');
    for(const xml of [
        '<m:borderBox><m:borderBoxPr><m:hideTop/><m:hideBot/><m:hideRight/></m:borderBoxPr>'+mathArg('e','x')+'</m:borderBox>',
        '<m:borderBox><m:borderBoxPr><m:strikeH/></m:borderBoxPr>'+mathArg('e','x')+'</m:borderBox>',
        '<m:groupChr><m:groupChrPr><m:chr m:val="⌢"/><m:pos m:val="top"/></m:groupChrPr>'+mathArg('e','AB')+'</m:groupChr>',
        '<m:nary><m:naryPr><m:subHide/></m:naryPr>'+mathArg('sub','0')+mathArg('e','x')+'</m:nary>',
        '<m:rad><m:radPr><m:degHide/></m:radPr>'+mathArg('deg','3')+mathArg('e','x')+'</m:rad>',
        '<m:box><m:boxPr><m:opEmu/></m:boxPr>'+mathArg('e','mod')+'</m:box>',
        '<m:r><m:rPr><m:lit/></m:rPr><m:t>a b</m:t></m:r>',
        '<m:r><m:t>x^2</m:t></m:r>'
    ])assert.throws(()=>convertOmmlToLatex(parsedMath(xml)),/xác minh/,xml);
    assert.equal(convertOmmlToLatex(parsedMath('<m:borderBox><m:borderBoxPr><m:hideTop m:val="0"/>'+
        '</m:borderBoxPr>'+mathArg('e','x')+'</m:borderBox>')),'\\boxed{x}');
});

test('Real set-difference glyph from Word corpus maps to setminus',()=>{
    const latex=convertOmmlToLatex(parsedMath(mathRun('B∖A={2;4}')));
    assert.equal(latex,'B\\setminus{}A=\\{2;4\\}');
    assert.equal(validateScientificLatexForImport(latex).ok,true);
});

test('Adjacent Unicode symbols do not become different LaTeX command names',()=>{
    assert.equal(convertOmmlToLatex(parsedMath(mathRun('αx'))),'\\alpha{}x');
    const latex=convertOmmlToLatex(parsedMath(mathRun('α')+mathRun('x')));
    assert.equal(latex,'\\alpha{}x');
    assert.equal(validateScientificLatexForImport(latex).ok,true);
});

test('Content controls and custom XML wrappers retain every question and formula in source order',async()=>{
    const normal=prefix+eqFraction+'</w:p>'+p('Đáp án: 1');
    const second='<w:sdt><w:sdtPr/><w:sdtContent>'+
        normal.replace('Câu 1:','Câu 2:')+'</w:sdtContent></w:sdt>';
    const third='<w:customXml><w:customXmlPr/>'+
        normal.replace('Câu 1:','Câu 3:')+'</w:customXml>';
    const report=await inspectScientificDocx(await fixture(normal+second+third));
    assert.equal(report.lines.length,6);
    assert.equal(report.formulas.length,3);
    assert.equal(report.issues.length,0);
    assert.match(report.lines[0].text,/Câu 1:/);
    assert.match(report.lines[2].text,/Câu 2:/);
    assert.match(report.lines[4].text,/Câu 3:/);
    assert.equal(new Set(report.formulas.map(f=>f.token)).size,3);
});

test('Unknown document/table wrappers and alternate content cannot silently drop or duplicate questions',async()=>{
    const cases=[
        '<w:altChunk r:id="chunk1"/>',
        '<w:sdt><w:sdtPr/></w:sdt>',
        '<w:tbl><w:sdt><w:sdtContent><w:tr><w:tc>'+p('Câu 2: hidden')+
            '</w:tc></w:tr></w:sdtContent></w:sdt></w:tbl>',
        '<w:p><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">'+
            '<mc:Choice Requires="w">'+p('Câu 2: choice')+'</mc:Choice>'+
            '<mc:Fallback>'+p('Câu 2: fallback')+'</mc:Fallback></mc:AlternateContent></w:p>'
    ];
    for(const extra of cases){
        const report=await inspectScientificDocx(await fixture(prefix+eqFraction+'</w:p>'+p('Đáp án: 1')+extra));
        assert.ok(report.issues.some(x=>x.kind==='structure'),'Unsupported source must be a document blocker: '+extra);
        const audited=verifyImportedWordQuestions([{id:'wrapper001',type:'TL',level:'NB',lesson:'BÀI 1',
            content:report.lines[0].text,answer:'1',options:{}}],report);
        assert.equal(checkWordImportBeforeSave(audited.questions,audited.documentIssues).ok,false);
    }
});


test('Greek variants and an existing superscript degree keep their source symbols',async()=>{
    for(const [source,latex] of [['φ','\\varphi{}'],['ϕ','\\phi{}'],['ε','\\varepsilon{}'],['ϵ','\\epsilon{}']]){
        assert.equal(convertOmmlToLatex(parsedMath(mathRun(source))),latex);
        const blob=await Packer.toBlob(new Document({sections:[{children:[new Paragraph({
            children:[makeWordMathRun(latex)]
        })]}]}));
        const zip=await JSZip.loadAsync(await blob.arrayBuffer());
        const xml=await zip.file('word/document.xml').async('string');
        assert.ok(xml.includes('<m:t>'+source+'</m:t>'),'Source glyph must survive a second Word export: '+source);
    }
    const degree=convertOmmlToLatex(parsedMath('<m:sSup>'+mathArg('e','450')+mathArg('sup','°')+'</m:sSup>'));
    assert.equal(degree,'{450}^{°}');
    const blob=await Packer.toBlob(new Document({sections:[{children:[new Paragraph({children:[makeWordMathRun(degree)]})]}]}));
    const zip=await JSZip.loadAsync(await blob.arrayBuffer());
    const xml=await zip.file('word/document.xml').async('string');
    assert.equal((xml.match(/<m:sSup>/g)||[]).length,1,'Do not add a second exponent to a degree already in m:sup');
    assert.ok(xml.includes('<m:t>°</m:t>'),'Preserve the original degree glyph rather than replacing it with a composition circle');
    assert.equal(convertOmmlToLatex(parsedMath(mathRun('450°'))),'450°');
});

test('Normal and upright Vietnamese text preserve spaces through import and re-export',async()=>{
    for(const properties of ['<m:nor/>','<m:sty m:val="p"/>']){
        const converted=convertOmmlToLatex(parsedMath('<m:r><m:rPr>'+properties+
            '</m:rPr><m:t xml:space="preserve">áp suất</m:t></m:r>'));
        assert.equal(converted,'\\text{áp suất}');
        const blob=await Packer.toBlob(new Document({sections:[{children:[new Paragraph({
            children:[makeWordMathRun(converted)]
        })]}]}));
        const zip=await JSZip.loadAsync(await blob.arrayBuffer());
        const xml=await zip.file('word/document.xml').async('string');
        assert.ok(xml.includes('áp suất'),'Vietnamese text cannot collapse its spaces');
    }
});

test('Double and triple integrals keep their exact operator glyphs',async()=>{
    for(const [symbol,command] of [['∬','\\iint'],['∭','\\iiint']]){
        const converted=convertOmmlToLatex(parsedMath('<m:nary><m:naryPr><m:chr m:val="'+symbol+
            '"/></m:naryPr>'+mathArg('e','f')+'</m:nary>'));
        assert.equal(converted,command+' f');
        assert.equal(validateScientificLatexForImport(converted).ok,true);
        const blob=await Packer.toBlob(new Document({sections:[{children:[new Paragraph({
            children:[makeWordMathRun(converted)]
        })]}]}));
        const zip=await JSZip.loadAsync(await blob.arrayBuffer());
        const xml=await zip.file('word/document.xml').async('string');
        assert.ok(xml.includes('m:val="'+symbol+'"'),'The integral must retain its multiplicity');
    }
});


test('Ruled Word matrices reconstruct array lines and preserve every cell border on re-export',async()=>{
    const namespace='http://schemas.openxmlformats.org/officeDocument/2006/math';
    const direct=(node,name)=>Array.from(node.childNodes||[]).filter(x=>x.nodeType===1&&x.localName===name);
    const propertyOn=(properties,name)=>{
        const node=direct(properties||{},name)[0];
        return Boolean(node)&&!['0','false','off'].includes(node.getAttributeNS(namespace,'val'));
    };
    const matrixSignature=xml=>{
        const dom=new DOMParser().parseFromString(xml,'application/xml');
        const matrix=dom.getElementsByTagNameNS(namespace,'m')[0];
        assert.ok(matrix,'Must retain a native OMML matrix');
        const columns=Array.from(matrix.getElementsByTagNameNS(namespace,'mc')).flatMap(column=>{
            const count=column.getElementsByTagNameNS(namespace,'count')[0];
            const alignment=column.getElementsByTagNameNS(namespace,'mcJc')[0];
            return Array(Number(count.getAttributeNS(namespace,'val'))).fill(alignment.getAttributeNS(namespace,'val'));
        });
        const rows=direct(matrix,'mr').map(row=>direct(row,'e').map(cell=>{
            const box=direct(cell,'borderBox')[0];
            const properties=box?direct(box,'borderBoxPr')[0]:null;
            return {
                text:Array.from(cell.getElementsByTagNameNS(namespace,'t')).map(t=>t.textContent).join(''),
                borders:{
                    top:Boolean(box)&&!propertyOn(properties,'hideTop'),
                    bottom:Boolean(box)&&!propertyOn(properties,'hideBot'),
                    left:Boolean(box)&&!propertyOn(properties,'hideLeft'),
                    right:Boolean(box)&&!propertyOn(properties,'hideRight')
                }
            };
        }));
        return {columns,rows};
    };
    const exportMath=async latex=>{
        const word=makeWordMathRun(latex);
        assert.ok(word instanceof WordMath);
        const blob=await Packer.toBlob(new Document({sections:[{children:[
            new Paragraph({children:[new TextRun('Câu 1: [BÀI 1][NB][TL] '),word]}),
            new Paragraph({text:'Đáp án: 1'})
        ]}]}));
        const data=new Uint8Array(await blob.arrayBuffer());
        const zip=await JSZip.loadAsync(data);
        return {data,xml:await zip.file('word/document.xml').async('string')};
    };
    const patterns=[
        '\\begin{array}{c|cc}&A&B\\\\\\hline A&1&0\\\\B&0&1\\end{array}',
        '\\begin{array}{l|rc|}\\hline x&y&z\\\\\\hline a&b&c\\\\\\hline\\end{array}'
    ];
    for(let i=0;i<patterns.length;i++){
        const original=await exportMath(patterns[i]);
        const report=await inspectScientificDocx(original.data);
        assert.equal(report.formulas[0].status,'parsed',report.formulas[0].reason);
        assert.match(report.formulas[0].latex,/^\\begin\{array\}/);
        assert.equal(validateScientificLatexForImport(report.formulas[0].latex).ok,true);
        const regenerated=await exportMath(report.formulas[0].latex);
        const sourceSignature=matrixSignature(original.xml);
        assert.deepEqual(matrixSignature(regenerated.xml),sourceSignature,'Every border must remain on the same cell');
        if(i===0){
            assert.deepEqual(sourceSignature.columns,['center','center','center']);
            assert.equal(sourceSignature.rows.length,3);
            for(let r=0;r<3;r++)for(let c=0;c<3;c++){
                assert.deepEqual(sourceSignature.rows[r][c].borders,{
                    top:false,bottom:r===0,left:false,right:c===0
                });
            }
        }
    }
});

test('An isolated or inconsistent partial cell border cannot be inferred as a full array rule',()=>{
    const props='<m:mPr><m:mcs><m:mc><m:mcPr><m:count m:val="2"/>'+
        '<m:mcJc m:val="center"/></m:mcPr></m:mc></m:mcs></m:mPr>';
    const cell=(text,boxed=false)=>'<m:e>'+(boxed?'<m:borderBox><m:borderBoxPr>'+
        '<m:hideTop/><m:hideBot/><m:hideLeft/></m:borderBoxPr>':'')+
        (boxed?mathArg('e',text):mathRun(text))+(boxed?'</m:borderBox>':'')+'</m:e>';
    // Right border exists only in row 1. Making a c|c array would add a new
    // border to row 2, which must never be inferred.
    const matrix='<m:m>'+props+'<m:mr>'+cell('a',true)+cell('b')+'</m:mr>'+
        '<m:mr>'+cell('c')+cell('d')+'</m:mr></m:m>';
    assert.throws(()=>convertOmmlToLatex(parsedMath(matrix)),/xác minh/);
    const literalSeparator='<m:m>'+props+'<m:mr>'+cell('a&amp;b',true)+cell('b')+'</m:mr>'+
        '<m:mr>'+cell('c',true)+cell('d')+'</m:mr></m:m>';
    assert.throws(()=>convertOmmlToLatex(parsedMath(literalSeparator)),/xác minh/,
        'A literal ampersand cannot be mistaken for an extra array column');
});

test('Deleting or fixing a broken question dynamically recalculates verification state and unlocks import, while partial save exports full Excel report',async()=>{
    const pngBase64='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const rels='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+
        '<Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>'+
        '</Relationships>';
    const pic='<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">'+
        '<a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'+
        '<pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';

    // Build a 3-question DOCX where:
    // - Câu 1 is 100% valid
    // - Câu 2 has 2 images in one option (A. 1 + pic + pic) AND missing answer
    // - Câu 3 is 100% valid
    const zip=new JSZip();
    zip.file('word/document.xml',pre+
        p('Câu 1: [BÀI 1][NB][4-1] Câu hỏi hợp lệ số 1')+
        p('A. 10')+p('B. 20')+p('C. 30')+p('D. 40')+p('Đáp án: B')+
        p('Câu 2: [BÀI 1][TH][4-1] Câu hỏi bị lỗi nhiều ảnh trong cùng một đáp án và thiếu đáp án')+
        '<w:p><w:r><w:t xml:space="preserve">A. 1 </w:t></w:r>'+pic+pic+'</w:p>'+
        p('B. 2')+p('C. 3')+p('D. 4')+
        p('Câu 3: [BÀI 2][VD][SQ] Tính 5 + 7')+
        p('Đáp án: 12')+
        post);
    zip.file('word/_rels/document.xml.rels',rels);
    zip.file('word/media/image1.png',Buffer.from(pngBase64,'base64'));
    const report=await inspectScientificDocx(await zip.generateAsync({type:'uint8array'}));

    // Notice report.issues has 1 image issue on line 8 (belonging to Câu 2)
    assert.equal(report.issues.length,1);
    assert.equal(report.lines[7].lineIssues.length,1);

    const rawQuestions=[
        {
            id:'q_valid_01',type:'4-1',level:'NB',lesson:'BÀI 1',
            content:'Câu hỏi hợp lệ số 1',answer:'B',image:'',
            options:{A:{text:'10',image:''},B:{text:'20',image:''},C:{text:'30',image:''},D:{text:'40',image:''}},
            __questionNumber:'1',__sourceLine:1,__questionStructuralErrors:[],
            __ownedImageCount:0,__originalOwnedImageCount:0,__ownedFormulaTokens:[],
            __ownedLineIssues:[],__originalOwnedLineIssues:[]
        },
        {
            id:'q_broken_02',type:'4-1',level:'TH',lesson:'BÀI 1',
            content:'Câu hỏi bị lỗi nhiều ảnh trong cùng một đáp án và thiếu đáp án',answer:'',image:'',
            options:{A:{text:'1',image:''},B:{text:'2',image:''},C:{text:'3',image:''},D:{text:'4',image:''}},
            __questionNumber:'2',__sourceLine:7,
            __questionStructuralErrors:[
                'Đoạn Word có nhiều ảnh cần xác minh vị trí; không tự loại bỏ ảnh.',
                'Câu hỏi này thiếu dòng "Đáp án:". Bạn phải ghi rõ đáp án (ví dụ: Đáp án: A) để hệ thống nhận diện.'
            ],
            __ownedImageCount:2,__originalOwnedImageCount:2,__ownedFormulaTokens:[],
            __ownedLineIssues:report.lines[7].lineIssues,
            __originalOwnedLineIssues:[...report.lines[7].lineIssues]
        },
        {
            id:'q_valid_03',type:'SQ',level:'VD',lesson:'BÀI 2',
            content:'Tính 5 + 7',answer:'12',image:'',options:{},
            __questionNumber:'3',__sourceLine:12,__questionStructuralErrors:[],
            __ownedImageCount:0,__originalOwnedImageCount:0,__ownedFormulaTokens:[],
            __ownedLineIssues:[],__originalOwnedLineIssues:[]
        }
    ];

    const verified=verifyImportedWordQuestions(rawQuestions,report);
    const active=[...verified.questions];
    const deleted=[];

    // Initial state: 2 valid questions, 1 broken question, 0 global-only issues
    const initialState=recalculateWordImportVerification(active,deleted,report,{totalHeadings:3});
    assert.equal(initialState.validQuestions.length,2);
    assert.equal(initialState.errorQuestions.length,1);
    assert.equal(initialState.globalOnlyDocumentIssues.length,0);
    assert.equal(initialState.canSaveValidSubset,true,'System must allow saving the 2 valid questions while skipping the 1 broken question');
    assert.ok(getQuestionImportBlockingReasons(active[1]).some(r=>/có nhiều ảnh/.test(r)));
    assert.ok(getQuestionImportBlockingReasons(active[1]).some(r=>/thiếu dòng "Đáp án:"/.test(r)));

    // Verify Excel export for partial save (saving validQuestions while keeping broken question skipped)
    const partialRows=buildWordImportResultRows(active,deleted,{
        saved:true,
        savedIds:new Set(initialState.validQuestions.map(q=>q.id))
    });
    assert.equal(partialRows.length,3);
    assert.equal(partialRows[0].status,'Đã lưu thành công');
    assert.equal(partialRows[1].status,'Không lưu (Câu bị lỗi)');
    assert.match(partialRows[1].errorReasons,/có nhiều ảnh/);
    assert.equal(partialRows[2].status,'Đã lưu thành công');

    const excelBytes=generateWordImportResultExcel(partialRows,{fileName:'De_Toan.docx',importKey:'batch123456'});
    assert.ok(excelBytes instanceof Uint8Array && excelBytes.byteLength>100);
    const wb=XLSX.read(excelBytes,{type:'array'});
    assert.deepEqual(wb.SheetNames,['KET_QUA_IMPORT','CAU_LOI_CAN_SUA']);
    const errorSheetRows=XLSX.utils.sheet_to_json(wb.Sheets['CAU_LOI_CAN_SUA'],{header:1});
    const errorSheetText=JSON.stringify(errorSheetRows);
    assert.match(errorSheetText,/Câu 2/);
    assert.match(errorSheetText,/có nhiều ảnh/);

    // Now simulate the user deleting broken Câu 2 on the Preview Modal
    const [removedQ]=active.splice(1,1);
    removedQ.__deletedOnPreview=true;
    deleted.push(removedQ);

    const afterDeleteState=recalculateWordImportVerification(active,deleted,report,{totalHeadings:3});
    assert.equal(afterDeleteState.errorQuestions.length,0,'No error questions remain after deleting Câu 2');
    assert.equal(afterDeleteState.documentIssues.length,0,'All document issues are cleared once broken Câu 2 is deleted');
    assert.equal(afterDeleteState.validQuestions.length,2);
    const finalGate=checkWordImportBeforeSave(afterDeleteState.validQuestions,afterDeleteState.globalOnlyDocumentIssues);
    assert.equal(finalGate.ok,true,JSON.stringify(finalGate.errors));
});

test('Word import preview modal prevents button overflow and opens result summary modal with Excel export after save',async()=>{
    const fs=await import('node:fs');
    const code=fs.readFileSync('src/main.js','utf8');
    assert.match(code,/window\.showWordImportResultSummaryModal\s*=/);
    assert.match(code,/id="word-import-summary-saved"/);
    assert.match(code,/id="word-import-summary-failed"/);
    assert.match(code,/id="btn-export-word-import-result-excel"/);
    assert.match(code,/window\.cancelWordImportPreview\s*=/);
    assert.match(code,/id="finalize-btn-submit"[\s\S]*whitespace-normal break-words max-w-full/);
    const finalizeSection=code.slice(code.indexOf('async function finalizeImport()'),code.indexOf('function parseQuestionsFromObjects(lines'));
    assert.match(finalizeSection,/window\.showWordImportResultSummaryModal\(lastCompletedWordImportReport\)/);
    assert.match(finalizeSection,/lastCompletedWordImportReport\s*=/);
});

test('Trailing content after Đáp án safely handles separators, explanations with OMML, split answers, echoes, and single answer images while failing closed on conflicts',async()=>{
    const {
        processWordImportTrailingLinesAfterAnswer,
        collectWordImportAnswerContinuation,
        extractInlineAnswerWithTrailingNote
    } = await import('../src/word-import-verification.js');
    const { validateBatchPayload } = await import('../functions/api/questions/import-word.ts');
    const { getOptionText } = await import('../src/exam-docx-generator.ts');

    const imgData='data:image/png;base64,'+png;

    // 1. Invisible chars, section dividers, page numbers, echoes -> 0 errors, clean question
    {
        const q={
            id:'trailing_safe_01',type:'4-1',level:'NB',lesson:'BÀI 12',
            content:'Phần tử nào tạo ô nhập dữ liệu?',answer:'D',image:'',
            options:{A:{text:'name.',image:''},B:{text:'label.',image:''},C:{text:'textarea.',image:''},D:{text:'input.',image:''}}
        };
        const lines=[
            {text:'Đáp án: D',image:''},
            {text:'\u200B\uFEFF  ',image:''},
            {text:'input.',image:''},
            {text:'(NB)',image:''},
            {text:'---',image:''},
            {text:'Trang 2/4',image:''},
            {text:'PHẦN II. CÂU HỎI TRẮC NGHIỆM ĐÚNG SAI',image:''},
            {text:'Câu 17: [BÀI 13][TH][TF4] Câu tiếp theo',image:''}
        ];
        const verdict=processWordImportTrailingLinesAfterAnswer({lines,startIndex:1,question:q,questionNumber:'16'});
        assert.deepEqual(verdict.errors,[]);
        assert.equal(verdict.nextIndex,7);
        assert.equal(q.options.explanation,undefined);
    }

    // 2. Explanation + OMML formula + single trailing image -> safely preserved & passes server validateBatchPayload
    {
        const docBytes=await fixture(
            p('Câu 16: [BÀI 12][NB][4-1] Kết quả là bao nhiêu?')+
            p('A. 1')+p('B. 2')+p('C. 3')+p('D. 4')+
            p('Đáp án: B')+
            '<w:p><w:r><w:t xml:space="preserve">Giải thích: Áp dụng </w:t></w:r>'+eqFraction+'</w:p>'+
            '<w:p><w:r><w:t xml:space="preserve">Hình minh họa đáp án </w:t></w:r><w:drawing><a:blip r:embed="rId8"/></w:drawing></w:p>'+
            p('Câu 17: [BÀI 12][NB][4-1] Câu sau'),
            {images:true}
        );
        const report=await inspectScientificDocx(docBytes);
        const q={
            id:'trailing_expl_omml_02',type:'4-1',level:'NB',lesson:'BÀI 12',
            content:'Kết quả là bao nhiêu?',answer:'B',image:'',
            options:{A:{text:'1',image:''},B:{text:'2',image:''},C:{text:'3',image:''},D:{text:'4',image:''}},
            __ownedImageCount:1
        };
        const verdict=processWordImportTrailingLinesAfterAnswer({
            lines:report.lines,startIndex:6,question:q,questionNumber:'16'
        });
        assert.deepEqual(verdict.errors,[]);
        assert.equal(verdict.nextIndex,8);
        assert.match(q.options.explanation,/Áp dụng __WMATH_000001__/);
        assert.equal(q.options.answerImage,report.lines[7].image);

        const verified=verifyImportedWordQuestions([q],report);
        assert.equal(verified.documentIssues.length,0);
        assert.equal(verified.questions[0].__wordImportIssues.length,0);
        assert.match(verified.questions[0].options.explanation,/\$\\frac\{/);
        assert.equal(verified.questions[0].__wordFormulaSources[0].field,'option.explanation');
        assert.equal(checkWordImportBeforeSave(verified.questions,verified.documentIssues).ok,true);

        const apiErrors=validateBatchPayload({
            batchId:'batch-123456789012',
            fileName:'De_Tin_12.docx',
            sourceSha256:'a'.repeat(64),
            questions:[{
                ...verified.questions[0],
                formulaSources:verified.questions[0].__wordFormulaSources,
                importIssues:[]
            }]
        });
        assert.deepEqual(apiErrors,[]);
        // Verify getOptionText never picks explanation as option text
        assert.equal(getOptionText({explanation:'Giải thích',answerImage:imgData}),'');
    }

    // 3. Split Đáp án: value on next line + inline explanation note
    {
        const lines=[
            {text:'Đáp án:',image:''},
            {text:'C.',image:''},
            {text:'Lời giải: Vì C đúng theo bài học.',image:''},
            {text:'Câu 24: [BÀI 12][TH][4-1] Tiếp theo',image:''}
        ];
        const collected=collectWordImportAnswerContinuation(lines,0,'4-1','');
        assert.equal(collected.answer,'C');
        assert.equal(collected.nextIndex,2);

        const inline=extractInlineAnswerWithTrailingNote('4-1','A (Giải thích: đúng)',{A:{text:'test'}});
        assert.deepEqual(inline,{answer:'A',note:'Giải thích: đúng'});

        // Ambiguous "A hoặc B" must NEVER be trimmed to A
        const ambiguous=extractInlineAnswerWithTrailingNote('4-1','A hoặc B',{A:{text:'x'},B:{text:'y'}});
        assert.equal(ambiguous.answer,'A hoặc B');
    }

    // 4. Fail-safe blockers: unheaded A-D block, conflicting second Đáp án, and 2+ trailing images
    {
        const qBase=()=>({
            id:'trailing_block_01',type:'4-1',level:'NB',lesson:'BÀI 12',
            content:'Hỏi?',answer:'A',image:'',
            options:{A:{text:'1',image:''},B:{text:'2',image:''},C:{text:'3',image:''},D:{text:'4',image:''}}
        });

        const unheaded=processWordImportTrailingLinesAfterAnswer({
            lines:[{text:'Đáp án: A'},{text:'A. X'},{text:'B. Y'}],
            startIndex:1,question:qBase(),questionNumber:'16'
        });
        assert.ok(unheaded.errors.some(e=>e.type==='orphan_content'&&/thiếu tiêu đề "Câu X:"/.test(e.message)));

        const conflict=processWordImportTrailingLinesAfterAnswer({
            lines:[{text:'Đáp án: A'},{text:'Đáp án: C'}],
            startIndex:1,question:qBase(),questionNumber:'16'
        });
        assert.ok(conflict.errors.some(e=>e.type==='ambiguous_answer'&&/mâu thuẫn/.test(e.message)));

        const twoImages=processWordImportTrailingLinesAfterAnswer({
            lines:[{text:'Đáp án: A'},{text:'',image:imgData,images:[imgData,imgData]}],
            startIndex:1,question:qBase(),questionNumber:'23'
        });
        assert.ok(twoImages.errors.some(e=>/hình ảnh dư thừa/.test(e.message)));
    }
});

test('showImportModal uses compact #docx-drop-zone and pinned shrink-0 footer so buttons are never obscured', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const mainSource = fs.readFileSync(path.resolve('src/main.js'), 'utf8');
    const startIdx = mainSource.indexOf('window.showImportModal = function showImportModal()');
    assert.ok(startIdx !== -1, 'showImportModal must exist in src/main.js');
    const endIdx = mainSource.indexOf('window.importQuestions = async function importQuestions()', startIdx);
    assert.ok(endIdx > startIdx, 'showImportModal block end must be located cleanly');
    const modalSrc = mainSource.slice(startIdx, endIdx);

    const requiredIds = [
        'tab-default', 'tab-underline', 'tab-bold', 'import-answer-format',
        'content-default', 'content-underline', 'content-bold',
        'docx-drop-zone', 'docx-file-name', 'import-file',
        'import-progress-container', 'import-progress-status',
        'import-progress-percent', 'import-progress-bar',
        'import-btn-cancel', 'import-btn-submit'
    ];
    for (const id of requiredIds) {
        assert.ok(modalSrc.includes(`id="${id}"`), `showImportModal must keep element id="${id}"`);
    }

    assert.match(modalSrc, /h-full max-h-full flex flex-col box-border overflow-hidden/, 'Modal root must use full-height flex column');
    assert.match(modalSrc, /flex-1 min-h-0 overflow-y-auto/, 'Middle body must scroll independently inside flex column');
    assert.match(modalSrc, /<div class="pt-3 mt-2\.5 border-t border-gray-100 flex[^"]*shrink-0[^"]*">[\s\S]*id="import-btn-cancel"[\s\S]*id="import-btn-submit"/, 'Action footer must stay shrink-0 outside the scrollable body');
    assert.ok(!/id="docx-drop-zone"[^>]*\bp-6 md:p-8\b/.test(modalSrc), 'Drop zone should stay compact instead of oversized p-6 md:p-8');
});

test('exportCurrentWordImportExcel safely hosts download anchor inside modal with fallback link and valid XLSX output', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const mainSource = fs.readFileSync(path.resolve('src/main.js'), 'utf8');
    const exportStart = mainSource.indexOf('window.exportCurrentWordImportExcel = async function exportCurrentWordImportExcel');
    const summaryStart = mainSource.indexOf('window.showWordImportResultSummaryModal = function showWordImportResultSummaryModal');
    assert.ok(exportStart !== -1 && summaryStart > exportStart);
    const exportBlock = mainSource.slice(exportStart, summaryStart);

    assert.match(exportBlock, /document\.getElementById\('modal-content'\)\s*\|\|\s*document\.body/, 'Download anchor must prefer #modal-content so modal guard never cancels it');
    assert.match(exportBlock, /word-import-result-excel-direct-link/, 'Summary modal should expose direct fallback link after export click');
    assert.match(exportBlock, /lastCompletedWordImportReport\.savedRows/, 'Saved-mode export must fall back to savedRows/failedRows when rows is empty');
    assert.match(exportBlock, /showToast\(`📥 Đã xuất file Excel kết quả:/);

    const { generateWordImportResultExcel } = await import('../src/exam-excel-generator.ts');
    const bytes = generateWordImportResultExcel([
        { stt: 1, questionNumber: '1', questionLabel: 'Câu 1', sourceLine: 2, lesson: 'Bài 12', level: 'NB', type: '4-1', content: 'Nội dung $x^2$', answer: 'A', hasImage: 'Không', formulaCount: 1, statusCode: 'SAVED', statusText: 'Đã lưu thành công', errorReasons: '' },
        { stt: 2, questionNumber: '2', questionLabel: 'Câu 2', sourceLine: 15, lesson: 'Bài 12', level: 'TH', type: '4-1', content: 'Lỗi', answer: '', hasImage: 'Không', formulaCount: 0, statusCode: 'ERROR_SKIPPED', statusText: 'Không lưu (Lỗi)', errorReasons: 'Thiếu đáp án' }
    ], { fileName: 'De_Kiem_Tra.docx', saved: true, importKey: 'batch-ok-1' });
    assert.ok(bytes instanceof Uint8Array && bytes.length > 200);
    assert.equal(bytes[0], 0x50);
    assert.equal(bytes[1], 0x4b);
    const wb = XLSX.read(bytes, { type: 'array' });
    assert.deepEqual(wb.SheetNames, ['KET_QUA_IMPORT', 'CAU_LOI_CAN_SUA']);

    // Verify styled ExcelJS export path merges banners, freezes header, sets autoFilter, and styles error cells
    const { generateStyledWordImportResultExcel } = await import('../src/exam-excel-generator.ts');
    assert.match(mainSource, /generateStyledWordImportResultExcel\(rows,\s*exportMeta,\s*window\.ExcelJS\)/);

    const createdSheets = [];
    class FakeWorkbook {
        addWorksheet(name) {
            const cells = new Map();
            const rowsMap = new Map();
            const getCell = addr => {
                if (!cells.has(addr)) cells.set(addr, {});
                return cells.get(addr);
            };
            const getRow = num => {
                if (!rowsMap.has(num)) {
                    const rowCells = new Map();
                    const rowObj = {
                        height: 0,
                        _values: [],
                        set values(v) {
                            rowObj._values = v;
                            v.forEach((val, i) => { rowObj.getCell(i + 1).value = val; });
                        },
                        get values() { return rowObj._values; },
                        getCell(col) {
                            if (!rowCells.has(col)) rowCells.set(col, {});
                            return rowCells.get(col);
                        },
                        eachCell(optOrCb, maybeCb) {
                            const cb = typeof optOrCb === 'function' ? optOrCb : maybeCb;
                            const maxCol = Math.max(rowObj._values.length, rowCells.size, 1);
                            for (let c = 1; c <= maxCol; c++) cb(rowObj.getCell(c), c);
                        }
                    };
                    rowsMap.set(num, rowObj);
                }
                return rowsMap.get(num);
            };
            const sheet = {
                name,
                pageSetup: {},
                views: [],
                autoFilter: null,
                merges: [],
                columns: [],
                getCell,
                getRow,
                mergeCells(range) { sheet.merges.push(range); },
                addRow(vals) {
                    const nextNum = Math.max(0, ...rowsMap.keys()) + 1;
                    const r = getRow(nextNum);
                    r.values = vals;
                    return r;
                },
                rowsMap,
                cells
            };
            createdSheets.push(sheet);
            return sheet;
        }
        get xlsx() {
            return { writeBuffer: async () => new Uint8Array([0x50, 0x4b, 0x03, 0x04]) };
        }
    }
    const styledBytes = await generateStyledWordImportResultExcel([
        { stt: 1, questionNumber: '1', questionLabel: 'Câu 1', sourceLine: 2, lesson: 'Bài 12', level: 'NB', type: '4-1', content: 'Nội dung $x^2$', answer: 'A', hasImage: 'Không', formulaCount: 1, statusCode: 'SAVED', statusText: 'Đã lưu thành công', errorReasons: '' },
        { stt: 2, questionNumber: '2', questionLabel: 'Câu 2', sourceLine: 15, lesson: 'Bài 12', level: 'TH', type: '4-1', content: 'Lỗi', answer: '', hasImage: 'Không', formulaCount: 0, statusCode: 'ERROR_SKIPPED', statusText: 'Không lưu (Lỗi)', errorReasons: 'Thiếu đáp án' }
    ], { fileName: 'De_Kiem_Tra.docx', saved: true, importKey: 'batch-ok-1' }, { Workbook: FakeWorkbook });

    assert.equal(styledBytes[0], 0x50);
    assert.equal(createdSheets.length, 2);
    assert.equal(createdSheets[0].name, 'KET_QUA_IMPORT');
    assert.ok(createdSheets[0].merges.includes('A1:L1'));
    assert.equal(createdSheets[0].views[0]?.state, 'frozen');
    assert.ok(createdSheets[0].autoFilter);
    assert.equal(createdSheets[0].cells.get('A1')?.fill?.fgColor?.argb, 'FF15803D');
    assert.equal(createdSheets[1].name, 'CAU_LOI_CAN_SUA');
    assert.ok(createdSheets[1].merges.includes('A1:J1'));
    assert.equal(createdSheets[1].views[0]?.ySplit, 4);
});

