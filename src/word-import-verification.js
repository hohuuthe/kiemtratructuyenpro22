/**
 * Verification gate for Word -> question bank.
 * Never mutate the original source or silently "repair" an ambiguous formula.
 * All selected questions must be verified BEFORE the DB transaction begins.
 */
import katex from 'katex';
import {verifyMathTypeSource} from './word-mathtype-reader.js';
import 'katex/dist/contrib/mhchem.js';
import { Math as WordMath } from 'docx/math';
import { DOMParser } from '@xmldom/xmldom';
import { makeWordMathRun } from './exam-docx-generator.ts';
import { expandMhchemForWordMath, standaloneMhchemCommand, parseChemicalMath } from './word-editable-chemistry.js';
import { splitScientificContent } from './scientific-formula-tokenizer.js';
import { findIncompleteWordFractions } from './question-bank-docx-generator.ts';
import { WORD_FORMULA_TOKEN, WORD_IMPORT_ENGINE_VERSION, convertOmmlToLatex } from './word-omml-reader.js';

const FIELD_NAMES = ['content', 'answer'];
const optionText = option => typeof option === 'string' ? option : String(option?.text ?? '');
const allowedTypes = new Set(['4-1','TF4','SQ','TL']);
const allowedLevels = new Set(['NB','TH','VD','VDC']);
const WORD_SECTION_BOUNDARY_RE = /^(?:PHẦN\s+(?:[IVXLCDM]+|\d+|[A-D])\b.*|(?:[IVXLCDM]+)\.\s*(?:PHẦN|CÂU HỎI|TRẮC NGHIỆM|ĐÚNG\s*[\/-]?\s*SAI|TRẢ LỜI NGẮN|TỰ LUẬN|NHẬN BIẾT|THÔNG HIỂU|VẬN DỤNG).*|(?:MỨC ĐỘ|CHỦ ĐỀ|CHƯƠNG)\s*(?:[IVXLCDM0-9A-Z]+)?\s*[:.\-–—].*|BÀI\s+\d+\s*[:.\-–—].*|(?:NHẬN BIẾT|THÔNG HIỂU|VẬN DỤNG(?:\s+CAO)?)\s*[:.\-–—]?|(?:[-_=*~•.\s]*)(?:HẾT(?:\s+(?:PHẦN|ĐỀ|BÀI)\s*[IVXLCDM0-9A-Z]*)?|KẾT THÚC(?:\s+.*)?|THE END)(?:[-_=*~•.\s]*)|(?:Trang|Page|Tr\.?)\s*\d+(?:\s*[/\\]\s*\d+)?)$/i;
const WORD_EXPLANATION_PREFIX_RE = /^(?:Lời\s+giải(?:\s+chi\s+tiết)?|Hướng\s+dẫn(?:\s+giải(?:\s+chi\s+tiết)?)?|Giải\s+thích|Giải\s+chi\s+tiết|Phân\s+tích|Ghi\s+chú|Chú\s+ý|Lưu\s+ý|Nhận\s+xét|Phương\s+pháp|Cách\s+giải|Đáp\s+số|Ví\s+dụ|Giải(?=\s*[:.：-]|\s*$)|HDG?(?=\s*[:.：-]|\s*$)|LG(?=\s*[:.：-]|\s*$))\s*[:.：-]?\s*(.*)$/i;
const WORD_TRAILING_ANSWER_LINE_RE = /^Đáp\s*án\s*(?:đúng|chính\s*xác)?\s*(?:là)?\s*[:.：]?\s*(.*)$/i;
const WORD_CHOICE_LINE_RE = /^[A-D]\s*[.):：]/i;
const WORD_PURE_DECORATION_RE = /^[-_=*~•·.…—–+|/\\()\[\]{},;:!?@#$%^&]+$/;

export function stripWordImportFormattingOnly(value) {
    return String(value ?? '')
        .replace(/\[\[\/?(?:U|B)\]\]/g, '')
        .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u00AD]/g, '')
        .replace(/\u00A0/g, ' ')
        .trim();
}

export function parseWordImportExplanationPrefix(value) {
    const clean = stripWordImportFormattingOnly(value);
    if (!clean) return null;
    const match = clean.match(WORD_EXPLANATION_PREFIX_RE);
    if (!match) return null;
    return {
        isExplanation: true,
        body: String(match[1] ?? '').trim(),
        rawLine: clean
    };
}

export function isIgnorableTrailingSeparatorLine(value, options = {}) {
    if (options.hasImage || options.hasFormulaToken) return false;
    const clean = stripWordImportFormattingOnly(value);
    if (!clean) return true;
    if (WORD_PURE_DECORATION_RE.test(clean)) return true;
    if (clean.length <= 140 && !/[?？]$/.test(clean) && WORD_SECTION_BOUNDARY_RE.test(clean)) {
        return true;
    }
    return false;
}

export function extractInlineAnswerWithTrailingNote(type, rawAnswer, options = null) {
    const clean = stripWordImportFormattingOnly(rawAnswer);
    if (!clean || type !== '4-1') {
        return { answer: clean, note: '' };
    }
    const exactSingle = clean.match(/^([A-D])\s*[.):：]?$/i);
    if (exactSingle) {
        return { answer: exactSingle[1].toUpperCase(), note: '' };
    }
    const annotated = clean.match(/^([A-D])\s*(?:\(([^)]+)\)|[.):：\-–—]\s+(.+))$/i);
    if (!annotated) {
        return { answer: clean, note: '' };
    }
    const letter = annotated[1].toUpperCase();
    const tail = String(annotated[2] ?? annotated[3] ?? '').trim();
    if (!tail) return { answer: letter, note: '' };
    // Never guess when tail lists other option letters (e.g. "A hoặc B", "A, C", "A&B")
    if (/^(?:hoặc|or|và|and|,|&|\/|;|\s)*[A-D]\b/i.test(tail)) {
        return { answer: clean, note: '' };
    }
    if (/^(?:NB|TH|VD|VDC)$/i.test(tail)) {
        return { answer: letter, note: '' };
    }
    const chosenText = stripWordImportFormattingOnly(
        typeof options?.[letter] === 'string' ? options[letter] : (options?.[letter]?.text || '')
    );
    const norm = s => s.replace(/[.。!！?？;:,]+$/g, '').trim().toLowerCase();
    if (chosenText && chosenText !== '(Xem hình ảnh)' && norm(tail) === norm(chosenText)) {
        return { answer: letter, note: '' };
    }
    if (parseWordImportExplanationPrefix(tail) || annotated[2]) {
        return { answer: letter, note: tail };
    }
    return { answer: clean, note: '' };
}

export function collectWordImportAnswerContinuation(lines,startIndex,type,initialAnswer='') {
    const source=Array.isArray(lines)?lines:[];
    const at=Number.isInteger(startIndex)&&startIndex>=0?startIndex:0;
    let answer=stripWordImportFormattingOnly(initialAnswer);
    const atImages=Array.isArray(source[at]?.images)&&source[at].images.length>0
        ? source[at].images
        : (source[at]?.image ? [source[at].image] : []);
    let answerImage=atImages.length===1 ? atImages[0] : '';
    let nextIndex=at+1;
    const multiline=type==='TL'||(type==='SQ'&&!answer);
    if(!multiline) {
        if(!answer) {
            let probe=nextIndex;
            while(probe<source.length) {
                const probeClean=stripWordImportFormattingOnly(source[probe]?.text||'');
                const probeImgs=Array.isArray(source[probe]?.images)&&source[probe].images.length>0
                    ? source[probe].images
                    : (source[probe]?.image ? [source[probe].image] : []);
                if(/^Câu\s*\d+[:.：]?/i.test(probeClean)) break;
                if(!probeClean && probeImgs.length===0) { probe++; continue; }
                if(!probeClean && probeImgs.length===1 && !answerImage) {
                    answerImage=probeImgs[0];
                    probe++;
                    nextIndex=probe;
                    continue;
                }
                if(probeClean && probeImgs.length<=1 &&
                    !parseWordImportExplanationPrefix(probeClean) &&
                    !isIgnorableTrailingSeparatorLine(probeClean,{hasImage:probeImgs.length>0})) {
                    let candidate=probeClean;
                    const labeled=candidate.match(WORD_TRAILING_ANSWER_LINE_RE);
                    if(labeled && labeled[1]) candidate=labeled[1].trim();
                    const cleaned41=type==='4-1' ? candidate.replace(/^([A-D])\s*[.):：]$/i,'$1') : candidate;
                    const verdict=normalizeWordImportAnswer(type, cleaned41);
                    if(verdict.ok) {
                        answer=verdict.value;
                        if(!answerImage && probeImgs.length===1) answerImage=probeImgs[0];
                        nextIndex=probe+1;
                    }
                }
                break;
            }
        }
        if(!answerImage && atImages.length===0 && nextIndex<source.length) {
            const nextClean=stripWordImportFormattingOnly(source[nextIndex]?.text||'');
            const nextImgs=Array.isArray(source[nextIndex]?.images)&&source[nextIndex].images.length>0
                ? source[nextIndex].images
                : (source[nextIndex]?.image ? [source[nextIndex].image] : []);
            if(!nextClean && nextImgs.length===1) {
                answerImage=nextImgs[0];
                nextIndex++;
            }
        }
        return {answer,answerImage,nextIndex};
    }
    const parts=answer?[answer]:[];
    while(nextIndex<source.length) {
        const text=String(source[nextIndex]?.text||'').trim();
        const structural=stripWordImportFormattingOnly(text);
        if(/^Câu\s*\d+[:.：]?/i.test(structural)) break;
        const hasImgs=Array.isArray(source[nextIndex]?.images)?source[nextIndex].images.length>0:Boolean(source[nextIndex]?.image);
        const hasMath=new RegExp(WORD_FORMULA_TOKEN.source).test(text);
        if(!hasImgs && !hasMath && structural && WORD_SECTION_BOUNDARY_RE.test(structural) && !/[?？]$/.test(structural)) {
            break;
        }
        if(structural) parts.push(structural);
        if(!answerImage && source[nextIndex]?.image) answerImage=source[nextIndex].image;
        nextIndex++;
    }
    return {answer:parts.join('\n').trim(),answerImage,nextIndex};
}

export function processWordImportTrailingLinesAfterAnswer({ lines, startIndex, question, questionNumber }) {
    const source = Array.isArray(lines) ? lines : [];
    let i = Number.isInteger(startIndex) && startIndex >= 0 ? startIndex : 0;
    const endIndex = (() => {
        let idx = i;
        while (idx < source.length) {
            const c = stripWordImportFormattingOnly(source[idx]?.text || '');
            if (/^Câu\s*\d+[:.：]?/i.test(c)) break;
            idx++;
        }
        return idx;
    })();
    if (endIndex <= i) return { nextIndex: endIndex, errors: [] };

    const qNumLabel = String(questionNumber || question?.__questionNumber || '');
    const errors = [];
    const trailingOptionLines = [];
    const trailingImages = [];
    const explanationParts = [];
    let inExplanation = false;

    const existingAnswerVerdict = normalizeWordImportAnswer(question?.type, question?.answer);
    const normalizedExistingAns = existingAnswerVerdict.ok
        ? existingAnswerVerdict.value
        : stripWordImportFormattingOnly(question?.answer).toUpperCase();

    const stripEndPunct = s => stripWordImportFormattingOnly(s).replace(/[.。!！?？;:,]+$/g, '').trim().toLowerCase();
    const chosenOptionText = (question?.type === '4-1' && /^[A-D]$/.test(normalizedExistingAns))
        ? stripEndPunct(optionText(question?.options?.[normalizedExistingAns]))
        : '';

    for (let k = i; k < endIndex; k++) {
        const lineObj = source[k] || {};
        const lineNum = k + 1;
        const rawWithoutMarks = stripWordImportFormattingOnly(lineObj.text || '');
        const lineImgs = Array.isArray(lineObj.images) && lineObj.images.length > 0
            ? lineObj.images
            : (lineObj.image ? [lineObj.image] : []);
        const hasFormulaToken = new RegExp(WORD_FORMULA_TOKEN.source).test(rawWithoutMarks);

        if (lineImgs.length > 0) {
            trailingImages.push(...lineImgs);
        }
        if (!rawWithoutMarks && lineImgs.length === 0) {
            continue;
        }
        if (isIgnorableTrailingSeparatorLine(rawWithoutMarks, { hasImage: lineImgs.length > 0, hasFormulaToken })) {
            continue;
        }

        const expl = parseWordImportExplanationPrefix(rawWithoutMarks);
        if (expl) {
            inExplanation = true;
            if (expl.body) explanationParts.push(expl.body);
            continue;
        }

        if (!inExplanation) {
            const ansRepeatMatch = rawWithoutMarks.match(WORD_TRAILING_ANSWER_LINE_RE);
            if (ansRepeatMatch) {
                const candidateRaw = String(ansRepeatMatch[1] || '').trim();
                if (!candidateRaw) {
                    continue;
                }
                const cleanedCand = question?.type === '4-1'
                    ? candidateRaw.replace(/^([A-D])\s*[.):：]$/i, '$1')
                    : candidateRaw;
                const candVerdict = normalizeWordImportAnswer(question?.type, cleanedCand);
                const sameAnswer = candVerdict.ok && existingAnswerVerdict.ok
                    ? candVerdict.value === existingAnswerVerdict.value
                    : stripEndPunct(candidateRaw) === stripEndPunct(question?.answer);
                if (sameAnswer) {
                    continue;
                }
                errors.push({
                    type: 'ambiguous_answer',
                    line: lineNum,
                    text: rawWithoutMarks,
                    message: `Phát hiện dòng Đáp án thứ hai (${candidateRaw}) mâu thuẫn với đáp án đã nhận diện của Câu ${qNumLabel} (${question?.answer || ''}).`
                });
                continue;
            }

            if (lineImgs.length === 0 && !hasFormulaToken) {
                // Redundant level tag like (NB), [TH], (VD), (VDC)
                if (/^[\[(]?\s*(?:NB|TH|VD|VDC)\s*[\])]?$/i.test(rawWithoutMarks)) {
                    continue;
                }
                // Redundant explicit answer echo like "Đáp án đúng là D", "Chọn D", "=> D"
                const echoMatch = rawWithoutMarks.match(/^(?:Đáp\s*án\s*(?:đúng)?\s*(?:là)?|Chọn|Key|=>|→)\s*[:.：]?\s*([A-D]|[ĐS]{4}|[A-D](?:&[A-D])*)\.?$/i);
                if (echoMatch) {
                    const echoVerdict = normalizeWordImportAnswer(question?.type, echoMatch[1]);
                    if (echoVerdict.ok && existingAnswerVerdict.ok && echoVerdict.value === existingAnswerVerdict.value) {
                        continue;
                    }
                }
                // Exact echo of the chosen option's text right after "Đáp án: X"
                if (chosenOptionText && chosenOptionText !== '(xem hình ảnh)' && stripEndPunct(rawWithoutMarks) === chosenOptionText) {
                    continue;
                }
            }

            // Detect unheaded choice list (likely missing "Câu X:" on the next question)
            const hasMultiInlineChoices = [...rawWithoutMarks.matchAll(/(?:^|\t|\s{2,})([A-D])\s*[.):：]/gi)].length >= 2;
            if (WORD_CHOICE_LINE_RE.test(rawWithoutMarks) || hasMultiInlineChoices) {
                trailingOptionLines.push({ lineNum, text: rawWithoutMarks });
                continue;
            }
        }

        if (rawWithoutMarks) {
            explanationParts.push(rawWithoutMarks);
        }
    }

    if (trailingOptionLines.length > 0) {
        errors.push({
            type: 'orphan_content',
            line: trailingOptionLines[0].lineNum,
            text: trailingOptionLines[0].text,
            message: `Phát hiện dòng lựa chọn (${trailingOptionLines.map(x => x.text.slice(0, 45)).join('; ')}) nằm sau dòng Đáp án của Câu ${qNumLabel}. Có thể câu hỏi tiếp theo bị thiếu tiêu đề "Câu X:".`
        });
    }

    if (trailingImages.length > 0) {
        const hasExistingAnswerImage = Boolean(question?.options?.answerImage);
        if (!hasExistingAnswerImage && trailingImages.length === 1) {
            if (!question.options || typeof question.options !== 'object') question.options = {};
            question.options.answerImage = trailingImages[0];
        } else {
            errors.push({
                type: 'orphan_content',
                line: endIndex,
                text: '(Hình ảnh)',
                message: `Có ${trailingImages.length} hình ảnh dư thừa nằm sau dòng Đáp án của Câu ${qNumLabel}; chỉ cho phép tối đa 1 hình ảnh đi kèm đáp án.`
            });
        }
    }

    if (errors.length === 0 && explanationParts.length > 0 && question) {
        if (!question.options || typeof question.options !== 'object') question.options = {};
        const combinedExplanation = [question.options.explanation, ...explanationParts]
            .map(s => String(s || '').trim())
            .filter(Boolean)
            .join('\n');
        if (combinedExplanation) {
            question.options.explanation = combinedExplanation;
        }
    }

    return { nextIndex: endIndex, errors };
}

/** Answer grammar used by student TF4 grading: correct statement letters joined by &. */
export function normalizeWordImportAnswer(type, answer) {
    const raw = String(answer ?? '').trim();
    if (type === '4-1') {
        return /^[A-D]$/i.test(raw) ? {ok:true, value:raw.toUpperCase()} :
            {ok:false, reason:'Đáp án trắc nghiệm phải đúng một ký tự A, B, C hoặc D'};
    }
    if (type === 'TF4') {
        const compact = raw.toUpperCase().replace(/\s+/g,'');
        let letters;
        if (/^[ĐS]{4}$/.test(compact)) {
            letters = [...compact].flatMap((v,i)=>v==='Đ' ? ['ABCD'[i]] : []);
        } else if (/^[ABCD](?:[&,;][ABCD])*$/.test(compact)) {
            letters = compact.split(/[&,;]/);
        } else if (/^(?:NONE|KHÔNGCÓÝĐÚNG|----)$/.test(compact)) {
            letters = [];
        } else {
            return {ok:false,reason:'Đáp án Đúng/Sai phải là bốn ký tự Đ/S hoặc danh sách các ý đúng A&B'};
        }
        if (new Set(letters).size !== letters.length) return {ok:false,reason:'Đáp án Đúng/Sai bị lặp ý'};
        return {ok:true,value:letters.length ? letters.sort().join('&') : 'NONE'};
    }
    if (type === 'SQ' || type === 'TL')
        return raw ? {ok:true,value:raw} : {ok:false,reason:'Thiếu đáp án'};
    return {ok:false,reason:'Loại câu hỏi không hợp lệ'};
}
const markedTokens = s => [...String(s || '').matchAll(new RegExp(WORD_FORMULA_TOKEN.source,'g'))].map(x=>x[0]);
function exactOccurrences(text, value) {
    const positions=[];
    if(!value)return positions;
    for(let from=0;from<text.length;) {
        const at=text.indexOf(value,from);
        if(at<0)break;
        positions.push(at);
        from=at+value.length;
    }
    return positions;
}
// A Word paragraph may contain OLE formulas inside literal $...$ math.
function delimitedWordMathSpans(text) {
    const spans=[],tick=String.fromCharCode(96);
    const escaped=at=>{let n=0;for(let p=at-1;p>=0&&text[p]==='\\';p--)n++;return n%2===1;};
    let opening=-1,delimiter='';
    for(let i=0;i<text.length;) {
        if(escaped(i)){i++;continue;}
        if(text[i]===tick) {
            const mark=text.startsWith(tick.repeat(3),i)?tick.repeat(3):tick;
            const end=text.indexOf(mark,i+mark.length);
            if(end>=0){i=end+mark.length;continue;}
        }
        if(text[i]!=='$'){i++;continue;}
        if(opening<0){
            delimiter=text.startsWith('$$',i)?'$$':'$';
            opening=i+delimiter.length;i=opening;
        }else if(text.startsWith(delimiter,i)){
            spans.push({start:opening,end:i,value:text.slice(opening,i),mark:delimiter});
            i+=delimiter.length;opening=-1;delimiter='';
        }else i++;
    }
    return spans;
}
function sourceFormulaSpans(text, latexValues) {
    const expected=[...new Set(latexValues.filter(value=>typeof value==='string'&&value.length))]
        .sort((a,b)=>b.length-a.length);
    const candidates=[];
    for(const span of delimitedWordMathSpans(text))for(const latex of expected) {
        for(const pos of exactOccurrences(span.value,latex)){
            if(/\\[A-Za-z]+$/.test(latex)&&/[A-Za-z]/.test(span.value[pos+latex.length]||''))continue;
            const ownsDelimiter=span.value===latex;
            candidates.push({
                value:latex,
                // A standalone math span is replaced WITH its original $...$
                // delimiters. Composite OLE fragments replace only the inner
                // source text and retain their shared enclosing delimiter.
                start:ownsDelimiter?span.start-span.mark.length:span.start+pos,
                end:ownsDelimiter?span.end+span.mark.length:span.start+pos+latex.length,
                mark:ownsDelimiter?span.mark:''
            });
        }
    }
    candidates.sort((a,b)=>(b.end-b.start)-(a.end-a.start)||a.start-b.start);
    const chosen=[];
    for(const candidate of candidates){
        if(!chosen.some(x=>candidate.start<x.end && candidate.end>x.start))chosen.push(candidate);
    }
    return chosen.sort((a,b)=>a.start-b.start);
}
export function validateScientificLatexForImport(latex) {
    const value=String(latex ?? '').trim();
    if(!value) return {ok:false, reason:'Công thức LaTeX rỗng'};
    if(value.length > 9000) return {ok:false,reason:'Công thức dài bất thường'};
    if(findIncompleteWordFractions(value).length) return {ok:false,reason:'Thiếu tử số hoặc mẫu số'};
    if(/\\(?:begin|end)\{[^}]+\}/.test(value)) {
        const stack=[];
        for (const match of value.matchAll(/\\(begin|end)\{([^}]+)\}/g)) {
            if (match[1]==='begin') stack.push(match[2]);
            else if (stack.pop()!==match[2]) return {ok:false,reason:'Môi trường LaTeX mở/đóng không tương ứng'};
        }
        if(stack.length) return {ok:false,reason:'Môi trường LaTeX mở/đóng không tương ứng'};
    }
    try {
        if(/\\(?:ce|pu)\s*\{/.test(value)) {
            // KaTeX's mhchem registration is not reliable across bundlers;
            // the student renderer uses MathJax for chemistry. Validate the
            // exact syntax against the Word chemistry parser and expand it
            // losslessly for Office Math instead of rejecting valid \ce.
            const standalone=standaloneMhchemCommand(value);
            if(standalone?.kind==='ce') parseChemicalMath(standalone.body);
            expandMhchemForWordMath(value);
        } else {
            katex.renderToString(value,{throwOnError:true,strict:'warn',trust:false,output:'html'});
        }
    } catch(e) { return {ok:false,reason:'Bộ kiểm chứng công thức không nhận dạng: '+String(e?.message||e).slice(0,200)}; }
    // A formula that renders on-screen but cannot round-trip to native
    // Office Math is held for explicit review rather than approved by guess.
    try {
        if(!(makeWordMathRun(value) instanceof WordMath)) {
            return {ok:false,reason:'Bộ xuất Word chưa tạo được Equation chỉnh sửa cho công thức này'};
        }
    } catch(e) {
        return {ok:false,reason:'Kiểm chứng Equation Word thất bại: '+String(e?.message||e).slice(0,180)};
    }
    return {ok:true};
}

/** Verify that automatic approval still agrees with the original Office Math. */
export function validateWordFormulaSourceForImport(source) {
    if (!source || !['verified','manual_verified'].includes(source.status)) {
        return {ok:false,reason:'Nguồn Equation chưa được xác minh'};
    }
    const verdict=validateScientificLatexForImport(source.latex);
    if (!verdict.ok) return verdict;
    if (!['omml','embedded','mathtype'].includes(source.sourceType) ||
        typeof source.sourceOmml!=='string' || !source.sourceOmml.trim() ||
        source.sourceOmml.length>150000 || /<!DOCTYPE|<!ENTITY/i.test(source.sourceOmml)) {
        return {ok:false,reason:'Nguồn Equation gốc bị thiếu hoặc không hợp lệ'};
    }
    if(source.sourceType==='mathtype') {
        try {verifyMathTypeSource(source.sourceOmml,source.latex,source.status);return {ok:true};}
        catch(error) {return {ok:false,reason:'Không xác minh được nguồn MathType: '+String(error?.message||error).slice(0,180)};}
    }
    try {
        const errors=[];
        const xml=new DOMParser({onError(level,message){
            if(level==='error'||level==='fatalError') errors.push(message);
        }}).parseFromString(source.sourceOmml,'application/xml');
        const root=xml.documentElement;
        if(errors.length || !root || root.localName==='parsererror') throw new Error('XML gốc không hợp lệ');
        if(source.sourceType==='omml' &&
            (root.namespaceURI!=='http://schemas.openxmlformats.org/officeDocument/2006/math' ||
             !['oMath','oMathPara'].includes(root.localName))) {
            throw new Error('Nguồn không phải Office Math');
        }
        // An explicitly reviewed correction may intentionally differ from an
        // unsupported original. Automatic approval must match the converter.
        if(source.status==='verified' &&
            (source.sourceType!=='omml' || convertOmmlToLatex(root)!==String(source.latex).trim())) {
            throw new Error('LaTeX không khớp với nguồn Office Math đã xác minh');
        }
    } catch(error) {
        return {ok:false,reason:'Không xác minh được nguồn Equation: '+String(error?.message||error).slice(0,180)};
    }
    return {ok:true};
}
function forEachField(q, fn) {
    for(const field of FIELD_NAMES) fn(field, String(q[field]||''), next => {q[field]=next;});
    if(q.options && typeof q.options==='object') {
        for(const key of ['A','B','C','D']) {
            const old=q.options[key];
            if(old === undefined) continue;
            const current=optionText(old);
            fn('option.'+key,current,next => {
                if(typeof old==='string') q.options[key]=next;
                else q.options[key]={...old,text:next};
            });
        }
        if(q.options.explanation !== undefined) {
            const current=String(q.options.explanation||'');
            fn('option.explanation',current,next=>{
                q.options.explanation=next;
            });
        }
    }
}
/**
 * Accepts parser's original equations and existing question-parser output.
 * Any unsupported/unmatched formula leaves question.__wordImportIssues and
 * blocks saving until teacher explicitly changes/approves the source.
 */
export function verifyImportedWordQuestions(rawQuestions, documentReport) {
    if(!Array.isArray(rawQuestions)) throw new Error('Không có danh sách câu hỏi hợp lệ');
    const originalRecords=new Map((documentReport?.formulas||[]).map(f=>[f.token,f]));
    const usedTokens=new Set();
    const tokenUseCounts=new Map();
    const questions=rawQuestions.map((original,index)=>{
        const q={...original,options:original.options && typeof original.options==='object'
            ? JSON.parse(JSON.stringify(original.options)) : {}};
        const issues=[],sources=[];
        if(!allowedTypes.has(q.type)) issues.push({field:'type',reason:'Loại câu hỏi không hợp lệ: '+q.type});
        if(!allowedLevels.has(q.level)) issues.push({field:'level',reason:'Mức độ không hợp lệ: '+q.level});
        forEachField(q,(field,text,write)=>{
            const existingMath=delimitedWordMathSpans(text);
            let normalized=text.replace(new RegExp(WORD_FORMULA_TOKEN.source,'g'), (token,at)=>{
                const record=originalRecords.get(token);
                usedTokens.add(token);
                tokenUseCounts.set(token,(tokenUseCounts.get(token)||0)+1);
                if(!record) {
                    issues.push({field,reason:'Không tìm thấy công thức trong dữ liệu Word gốc',token});
                    return token;
                }
                // Do the same provenance check used by the API at the time
                // of import, not only at Save. A pretty preview is not proof
                // that the editable Word source will pass server validation.
                const verdict=record.status==='parsed' ? validateWordFormulaSourceForImport({
                    status:'verified',sourceType:record.sourceType||'omml',
                    sourceOmml:record.originalOmml||'',latex:record.latex||''
                }) : {ok:false,reason:record.reason||'Nguồn Equation chưa hỗ trợ'};
                sources.push({
                    token,field,sourceType:record.sourceType||'omml',
                    sourceOmml:record.originalOmml||'',latex:record.latex||'',
                    status:verdict.ok?'verified':'review',
                    reason:verdict.ok?'':verdict.reason,
                    engineVersion:WORD_IMPORT_ENGINE_VERSION
                });
                if(!verdict.ok) {
                    issues.push({field,token,reason:verdict.reason,original:record.originalOmml});
                    return token;
                }
                const inside=existingMath.some(span=>at>=span.start && at+token.length<=span.end);
                return inside ? record.latex : '$'+record.latex+'$';
            });
            for(const expr of findIncompleteWordFractions(normalized)) {
                issues.push({field,reason:'Công thức LaTeX thiếu đối số; không tự điền',original:expr});
            }
            for(const token of splitScientificContent(normalized)) {
                if(token.type!=='math') continue;
                const verdict=validateScientificLatexForImport(token.value);
                if(!verdict.ok && !issues.some(x=>x.field===field && x.reason===verdict.reason)) {
                    issues.push({field,reason:verdict.reason,original:token.value});
                }
            }
            write(normalized);
        });
        // Each formula token may appear only once. Duplicates indicate a
        // damaged question segmentation and need manual review.
        const fieldTokens=sources.map(s=>s.token);
        if(new Set(fieldTokens).size!==fieldTokens.length) issues.push({field:'structure',reason:'Công thức Word bị gán lặp giữa các trường'});
        q.__wordFormulaSources=sources;
        q.__wordImportIssues=issues;
        q.__wordReviewed=false;
        q.__wordSourceIndex=index+1;
        return q;
    });
    const unmatched=[...originalRecords.keys()].filter(token=>!usedTokens.has(token));
    const repeated=[...tokenUseCounts.entries()].filter(([,n])=>n>1).map(([token])=>token);
    // Formula-specific diagnostics live on the actual question and can be
    // resolved there; document-wide blockers are only structural/media issues.
    const documentIssues=[...(documentReport?.issues||[]).filter(issue=>issue.kind!=='formula' && issue.kind!=='formula-notice')];
    if(unmatched.length)documentIssues.push({kind:'formula',reason:'Công thức Word không được gắn vào câu hỏi: '+unmatched.join(', ')});
    if(repeated.length)documentIssues.push({kind:'structure',reason:'Một Equation Word bị gán cho nhiều câu hỏi/đáp án: '+repeated.join(', ')});
    return {
        questions, documentIssues,
        stats:{
            totalQuestions:questions.length,
            totalFormulaObjects:originalRecords.size,
            verifiedFormulaObjects:questions.flatMap(q=>q.__wordFormulaSources).filter(x=>x.status==='verified').length,
            pendingQuestions:questions.filter(q=>q.__wordImportIssues.length).length,
            documentIssues:documentIssues.length
        }
    };
}

/** Apply an explicit, teacher-entered conversion to one original OMML token. */
export function correctImportedWordEquation(q, sourceToken, editedLatex) {
    const matches=(q?.__wordFormulaSources||[]).filter(x=>x.token===sourceToken);
    if(matches.length!==1)throw new Error('Không xác định được duy nhất nguồn Equation Word cần sửa');
    const source=matches[0];
    const verdict=validateScientificLatexForImport(editedLatex);
    if(!verdict.ok)throw new Error(verdict.reason);
    let targetField=source.field,oldValue,set;
    if(targetField==='content'||targetField==='answer') {
        oldValue=String(q[targetField]||'');
        set=value=>{q[targetField]=value;};
    } else if(targetField==='option.explanation') {
        oldValue=String(q.options?.explanation||'');
        set=value=>{
            if(!q.options||typeof q.options!=='object')q.options={};
            q.options.explanation=value;
        };
    } else if(/^option\.[A-D]$/.test(targetField)) {
        const key=targetField.split('.')[1],choice=q.options?.[key];
        oldValue=optionText(choice);
        set=value=>{
            if(typeof choice==='string')q.options[key]=value;
            else q.options[key]={...choice,text:value};
        };
    } else throw new Error('Trường công thức Word không hợp lệ: '+targetField);
    const tokenPositions=exactOccurrences(oldValue,sourceToken);
    let original=sourceToken,position,delimiter='$';
    if(tokenPositions.length) {
        if(tokenPositions.length!==1)throw new Error('Mã Equation xuất hiện ở nhiều vị trí: '+sourceToken);
        position=tokenPositions[0];
    } else {
        if(!source.latex || !['verified','manual_verified'].includes(source.status)) {
            throw new Error('Không còn mã Equation ở vị trí gốc: '+sourceToken);
        }
        const spans=sourceFormulaSpans(oldValue,[source.latex]);
        const peers=(q.__wordFormulaSources||[]).filter(other=>other.field===targetField &&
            other.latex===source.latex && ['verified','manual_verified'].includes(other.status));
        // Equal equations retain the source order within their field. A
        // missing or additional occurrence makes the target ambiguous.
        if(spans.length!==peers.length) {
            throw new Error('Không xác định chắc vị trí Equation gốc cần sửa: '+sourceToken);
        }
        const span=spans[peers.indexOf(source)];
        if(!span)throw new Error('Không còn Equation ở vị trí gốc: '+sourceToken);
        position=span.start;
        original=oldValue.slice(span.start,span.end);
        delimiter=span.mark;
    }
    set(oldValue.slice(0,position)+delimiter+String(editedLatex).trim()+delimiter+oldValue.slice(position+original.length));
    source.latex=String(editedLatex).trim();
    source.status='manual_verified';
    source.reason='';
    q.__wordImportIssues=(q.__wordImportIssues||[]).filter(x=>x.token!==sourceToken);
    q.__wordReviewed=true;
    return q;
}

export function checkWordImportBeforeSave(questions, documentIssues = []) {
    const errors = [];
    if (!Array.isArray(questions) || questions.length === 0) {
        return {ok:false, errors:['Không có câu hỏi để lưu'], questionCount:0};
    }
    if (documentIssues?.length) {
        errors.push('Tài liệu còn '+documentIssues.length+' vấn đề cấu trúc hoặc hình ảnh chưa xử lý.');
    }
    const ids = new Set();
    const sourceTokens = new Set();
    questions.forEach((q, i) => {
        const where = 'Câu '+(i+1);
        if (!q || typeof q !== 'object') {errors.push(where+': bản ghi không hợp lệ'); return;}
        if (!q.id || ids.has(String(q.id))) errors.push(where+': thiếu hoặc trùng ID câu hỏi');
        ids.add(String(q.id));
        if (!String(q.content||'').trim()) errors.push(where+': thiếu nội dung');
        if (!allowedTypes.has(q.type) || !allowedLevels.has(q.level)) errors.push(where+': phân loại không hợp lệ');
        const answerVerdict = normalizeWordImportAnswer(q.type, q.answer);
        if (!answerVerdict.ok || answerVerdict.value !== String(q.answer??'').trim())
            errors.push(where+': '+(answerVerdict.reason || 'Đáp án chưa được chuẩn hóa đúng quy tắc chấm điểm'));
        if (q.type === '4-1' || q.type === 'TF4') {
            for (const letter of ['A','B','C','D']) {
                if (!optionText(q.options?.[letter]).trim() && !q.options?.[letter]?.image) errors.push(where+': thiếu phương án '+letter);
            }
        }
        const fieldTexts=[['content',String(q.content||'')],['answer',String(q.answer||'')],
            ...['A','B','C','D'].map(letter=>['option.'+letter,optionText(q.options?.[letter])]),
            ...(q.options?.explanation!==undefined ? [['option.explanation',String(q.options.explanation||'')]] : [])];
        const texts=fieldTexts.map(([,value])=>value);
        const text=texts.join('\n');
        if (markedTokens(text).length) errors.push(where+': vẫn còn công thức Word chưa chuyển đổi');
        for (const frac of findIncompleteWordFractions(text)) errors.push(where+': LaTeX thiếu tử/mẫu '+frac.slice(0,80));
        const formulaCounts=new Map();
        for (const [fieldName,fieldText] of fieldTexts) {
            const counts=new Map();
            formulaCounts.set(fieldName,counts);
            const sourceLatexes=(q.__wordFormulaSources||[]).filter(source=>source?.field===fieldName).map(source=>source.latex);
            for(const span of sourceFormulaSpans(fieldText,sourceLatexes)) {
                counts.set(span.value,(counts.get(span.value)||0)+1);
            }
            for (const fragment of splitScientificContent(fieldText)) {
                if (fragment.type !== 'math') continue;
                const verdict=validateScientificLatexForImport(fragment.value);
                if (!verdict.ok) errors.push(where+': '+verdict.reason);
            }
        }
        if (q.__wordImportIssues?.length && !q.__wordReviewed) {
            errors.push(where+': còn '+q.__wordImportIssues.length+' vấn đề chưa được người dùng duyệt');
        }
        for (const source of q.__wordFormulaSources || []) {
            if (!source?.token || sourceTokens.has(source.token)) {
                errors.push(where+': công thức Word gốc bị trùng hoặc thiếu mã'); continue;
            }
            sourceTokens.add(source.token);
            if (!['verified','manual_verified'].includes(source.status)) {
                errors.push(where+': Equation Word gốc chưa chuyển đổi: '+source.token); continue;
            }
            const location = source.field === 'content' ? String(q.content||'')
                : source.field === 'answer' ? String(q.answer||'')
                : source.field === 'option.explanation' ? String(q.options?.explanation||'')
                : /^option\.[A-D]$/.test(source.field) ? optionText(q.options?.[source.field.split('.')[1]]) : '';
            const counts=formulaCounts.get(source.field),remaining=counts?.get(source.latex)||0;
            if (!source.latex || remaining<1) {
                errors.push(where+': công thức Equation khác nội dung đã được kiểm chứng '+source.token);
            } else counts.set(source.latex,remaining-1);
            const valid=validateWordFormulaSourceForImport(source);
            if (!valid.ok) errors.push(where+': công thức '+source.token+
                ' ('+source.field+') không đạt kiểm tra nguồn Word: '+valid.reason);
        }
    });
    return {ok:errors.length===0,errors,questionCount:questions.length};
}

export function countQuestionMappedImages(q) {
    if (!q || typeof q !== 'object') return 0;
    const choices = q.options && typeof q.options === 'object' ? q.options : {};
    const optionImages = ['A', 'B', 'C', 'D'].filter(k => Boolean(choices[k]?.image)).length;
    return Number(Boolean(q.image)) + optionImages + Number(Boolean(choices.answerImage));
}

export function getQuestionImportBlockingReasons(q) {
    if (!q || typeof q !== 'object') return ['Dữ liệu câu hỏi không hợp lệ'];
    const reasons = [];
    const pushUnique = (msg) => {
        const clean = String(msg || '').trim();
        if (clean && !reasons.includes(clean)) reasons.push(clean);
    };
    for (const err of (q.__questionStructuralErrors || [])) {
        pushUnique(typeof err === 'string' ? err : (err?.message || err?.reason || ''));
    }
    for (const issue of (q.__ownedLineIssues || [])) {
        pushUnique(issue?.reason || '');
    }
    if (typeof q.__ownedImageCount === 'number') {
        const mapped = countQuestionMappedImages(q);
        if (mapped !== q.__ownedImageCount && !reasons.some(r => /ảnh/i.test(r))) {
            pushUnique('Câu có ' + q.__ownedImageCount + ' ảnh trong Word nhưng chỉ liên kết được ' + mapped + ' ảnh.');
        }
    }
    if (Array.isArray(q.__wordImportIssues) && q.__wordImportIssues.length > 0 && !q.__wordReviewed) {
        for (const issue of q.__wordImportIssues) {
            pushUnique((issue.field ? issue.field + ': ' : '') + (issue.reason || 'Công thức cần kiểm tra'));
        }
    }
    const singleCheck = checkWordImportBeforeSave([q], []);
    if (!singleCheck.ok) {
        for (const err of singleCheck.errors) {
            const stripped = String(err || '').replace(/^Câu\s*\d+:\s*/i, '').trim();
            if (/còn \d+ vấn đề chưa được người dùng duyệt/.test(stripped) && reasons.length > 0) continue;
            if (reasons.length === 0 || !reasons.some(r => r.includes(stripped) || stripped.includes(r))) {
                pushUnique(stripped);
            }
        }
    }
    return reasons;
}

export function recalculateWordImportVerification(activeQuestions, deletedQuestions = [], documentReport = null, options = {}) {
    const active = Array.isArray(activeQuestions) ? activeQuestions : [];
    const deleted = Array.isArray(deletedQuestions) ? deletedQuestions : [];
    const orphanErrors = Array.isArray(options.orphanErrors) ? options.orphanErrors : [];
    const totalHeadings = typeof options.totalHeadings === 'number'
        ? options.totalHeadings
        : (active.length + deleted.length);

    const validQuestions = [];
    const errorQuestions = [];
    for (const q of active) {
        const reasons = getQuestionImportBlockingReasons(q);
        q.__blockingReasons = reasons;
        q.__isImportValid = reasons.length === 0;
        if (q.__isImportValid) validQuestions.push(q);
        else errorQuestions.push(q);
    }
    for (const q of deleted) {
        if (!Array.isArray(q.__blockingReasons) || q.__blockingReasons.length === 0) {
            q.__blockingReasons = getQuestionImportBlockingReasons(q);
        }
    }

    const allKnownQuestions = [...active, ...deleted];
    const ownedLineIssueSet = new Set(
        allKnownQuestions.flatMap(q => [...(q.__ownedLineIssues || []), ...(q.__originalOwnedLineIssues || [])])
    );

    const globalOnlyDocumentIssues = [];
    for (const issue of (documentReport?.issues || [])) {
        if (issue.kind === 'formula' || issue.kind === 'formula-notice') continue;
        if (ownedLineIssueSet.has(issue)) continue;
        globalOnlyDocumentIssues.push(issue);
    }

    const allReportFormulas = documentReport?.formulas || [];
    const usedTokens = new Set();
    const tokenUseCounts = new Map();
    for (const q of active) {
        const qTokens = new Set([
            ...((q.__wordFormulaSources || []).map(s => s.token)),
            ...(q.__ownedFormulaTokens || [])
        ]);
        for (const token of qTokens) {
            if (token) usedTokens.add(token);
        }
        for (const src of (q.__wordFormulaSources || [])) {
            if (src?.token) tokenUseCounts.set(src.token, (tokenUseCounts.get(src.token) || 0) + 1);
        }
    }
    const deletedTokens = new Set(deleted.flatMap(q => [
        ...((q.__wordFormulaSources || []).map(s => s.token)),
        ...(q.__ownedFormulaTokens || [])
    ]));
    const unmatchedTokens = allReportFormulas
        .map(f => f.token)
        .filter(token => !usedTokens.has(token) && !deletedTokens.has(token));
    if (unmatchedTokens.length) {
        globalOnlyDocumentIssues.push({
            kind: 'formula',
            reason: 'Công thức Word không được gắn vào câu hỏi: ' + unmatchedTokens.join(', ')
        });
    }
    const repeatedTokens = [...tokenUseCounts.entries()].filter(([, n]) => n > 1).map(([token]) => token);
    if (repeatedTokens.length) {
        globalOnlyDocumentIssues.push({
            kind: 'structure',
            reason: 'Một Equation Word bị gán cho nhiều câu hỏi/đáp án: ' + repeatedTokens.join(', ')
        });
    }

    if (documentReport && typeof documentReport.imageCount === 'number') {
        const hasOwnershipTracking = allKnownQuestions.some(q => typeof q.__ownedImageCount === 'number');
        if (hasOwnershipTracking) {
            const totalOwnedImages = allKnownQuestions.reduce(
                (sum, q) => sum + Number(q.__originalOwnedImageCount ?? q.__ownedImageCount ?? 0),
                0
            );
            if (documentReport.imageCount !== totalOwnedImages) {
                globalOnlyDocumentIssues.push({
                    kind: 'image_count',
                    reason: 'Word có ' + documentReport.imageCount + ' ảnh nhưng các câu hỏi chỉ chứa ' +
                        totalOwnedImages + ' ảnh (có ảnh nằm ngoài phạm vi câu hỏi).'
                });
            }
        } else {
            const mappedImages = active.reduce((sum, q) => sum + countQuestionMappedImages(q), 0);
            if (documentReport.imageCount !== mappedImages) {
                globalOnlyDocumentIssues.push({
                    kind: 'image_count',
                    reason: 'Word có ' + documentReport.imageCount + ' ảnh nhưng câu hỏi phân tích chỉ liên kết ' +
                        mappedImages + ' ảnh. Không được bỏ mất hoặc tự ghép nhầm ảnh.'
                });
            }
        }
    }

    if (totalHeadings !== active.length + deleted.length) {
        globalOnlyDocumentIssues.push({
            kind: 'count',
            reason: 'Phát hiện ' + totalHeadings + ' tiêu đề câu hỏi trong Word nhưng chỉ phân tích được ' +
                (active.length + deleted.length) + ' câu. Không được tự động bỏ sót.'
        });
    }

    for (const err of orphanErrors) {
        globalOnlyDocumentIssues.push({
            kind: 'structure',
            reason: 'Dòng ' + (err.line || '?') + ': ' + (err.message || err.type || 'Nội dung nằm ngoài câu hỏi')
        });
    }

    const questionDocumentIssues = errorQuestions.flatMap(q =>
        (q.__blockingReasons || []).map(reason => ({
            kind: 'question_error',
            questionId: q.id,
            questionNumber: q.__questionNumber || q.__wordSourceIndex,
            line: q.__sourceLine,
            reason: 'Câu ' + (q.__questionNumber || q.__wordSourceIndex || '?') +
                (q.__sourceLine ? ' (Dòng ' + q.__sourceLine + ')' : '') + ': ' + reason
        }))
    );

    const documentIssues = [...globalOnlyDocumentIssues, ...questionDocumentIssues];
    const validSubsetCheck = validQuestions.length > 0
        ? checkWordImportBeforeSave(validQuestions, globalOnlyDocumentIssues)
        : { ok: false, errors: ['Không có câu hỏi hợp lệ để lưu'] };

    return {
        questions: active,
        validQuestions,
        errorQuestions,
        deletedQuestions: deleted,
        globalOnlyDocumentIssues,
        questionDocumentIssues,
        documentIssues,
        canSaveValidSubset: validSubsetCheck.ok,
        validSubsetErrors: validSubsetCheck.errors,
        stats: {
            totalQuestions: active.length,
            validQuestionCount: validQuestions.length,
            errorQuestionCount: errorQuestions.length,
            deletedQuestionCount: deleted.length,
            totalFormulaObjects: allReportFormulas.length,
            verifiedFormulaObjects: active.flatMap(q => q.__wordFormulaSources || []).filter(x => ['verified', 'manual_verified'].includes(x.status)).length,
            pendingQuestions: errorQuestions.length,
            documentIssues: documentIssues.length
        }
    };
}

export function buildWordImportResultRows(activeQuestions, deletedQuestions = [], options = {}) {
    const savedMode = Boolean(options.saved);
    const savedIds = options.savedIds instanceof Set ? options.savedIds : null;
    const active = (Array.isArray(activeQuestions) ? activeQuestions : []).map(q => ({
        q,
        deleted: false
    }));
    const deleted = (Array.isArray(deletedQuestions) ? deletedQuestions : []).map(q => ({
        q,
        deleted: true
    }));
    const combined = [...active, ...deleted].sort((a, b) => {
        const lineA = Number(a.q?.__sourceLine || a.q?.__wordSourceIndex || 0);
        const lineB = Number(b.q?.__sourceLine || b.q?.__wordSourceIndex || 0);
        if (lineA !== lineB) return lineA - lineB;
        const numA = Number(a.q?.__questionNumber || 0);
        const numB = Number(b.q?.__questionNumber || 0);
        return numA - numB;
    });

    return combined.map((entry, idx) => {
        const q = entry.q || {};
        const reasons = Array.isArray(q.__blockingReasons) && q.__blockingReasons.length > 0
            ? q.__blockingReasons
            : getQuestionImportBlockingReasons(q);
        let statusCode = 'READY';
        let statusText = 'Hợp lệ (Sẵn sàng lưu)';
        if (entry.deleted) {
            statusCode = 'DELETED';
            statusText = savedMode
                ? 'Không lưu (Đã xóa trên form xem trước)'
                : 'Đã xóa trên form xem trước';
        } else if (reasons.length > 0 || (savedIds && !savedIds.has(q.id))) {
            statusCode = 'ERROR_SKIPPED';
            statusText = savedMode
                ? 'Không lưu (Câu bị lỗi)'
                : 'Bị lỗi (Cần sửa hoặc bỏ qua)';
        } else if (savedMode) {
            statusCode = 'SAVED';
            statusText = 'Đã lưu thành công';
        }
        const imageCount = countQuestionMappedImages(q);
        const formulaCount = Array.isArray(q.__wordFormulaSources) ? q.__wordFormulaSources.length : 0;
        const errorReasons = reasons.length > 0
            ? reasons.join(' | ')
            : (entry.deleted ? 'Người dùng đã chủ động xóa câu hỏi này trên form xem trước.' : '');
        return {
            stt: idx + 1,
            questionNumber: String(q.__questionNumber || (idx + 1)),
            questionLabel: 'Câu ' + String(q.__questionNumber || (idx + 1)),
            sourceLine: q.__sourceLine || '',
            lesson: String(q.lesson || ''),
            level: String(q.level || ''),
            type: String(q.type || ''),
            content: String(q.content || ''),
            answer: String(q.answer || ''),
            hasImage: imageCount > 0 ? ('Có (' + imageCount + ' ảnh)') : 'Không',
            formulaCount,
            statusCode,
            status: statusText,
            statusText,
            errorReasons
        };
    });
}


