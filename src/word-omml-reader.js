/**
 * Loss-aware Office Open XML Word importer.
 * Reads DOCX's original WordprocessingML / OMML structure, not flattened HTML.
 * Every Office Math object becomes a unique provenance token until validated.
 * Unsupported structures are kept in the review queue; never guessed.
 */
import JSZip from 'jszip';
import {readMathTypeRelationship} from './word-mathtype-reader.js';
import { scanWordImportMarks, stripWordImportMarks } from './word-underline-answers.js';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

export const WORD_IMPORT_ENGINE_VERSION = 'word-omml-1.3';
export const WORD_FORMULA_TOKEN = /__WMATH_[0-9]{6}__/g;
const MAX_DOCX_BYTES = 24 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES = 80 * 1024 * 1024;
const MAX_PART_BYTES = 25 * 1024 * 1024;
const MAX_PARTS = 1200;

const nameOf = node => node?.localName || node?.nodeName?.split(':').pop() || '';
const elements = node => Array.from(node?.childNodes || []).filter(child => child.nodeType === 1);
const child = (node, name) => elements(node).find(element => nameOf(element) === name);
const children = (node, name) => elements(node).filter(element => nameOf(element) === name);
const attr = (node, name) => {
    if (!node?.attributes) return null;
    for (let i = 0; i < node.attributes.length; i++) {
        const a = node.attributes.item(i);
        if (a && (a.name === name || nameOf(a) === name)) return a.value;
    }
    return null;
};
const descendants = (node, name) => {
    const result = [];
    for (const e of elements(node)) {
        if (nameOf(e) === name) result.push(e);
        result.push(...descendants(e, name));
    }
    return result;
};
const firstDesc = (node, name) => descendants(node, name)[0];
const textOf = node => String(node?.textContent || '');
const mathChildren = node => elements(node).filter(n => !['ctrlPr', 'rPr', 'argPr', 'sty', 'sPrePr', 'plcHide'].includes(nameOf(n)) && !nameOf(n).endsWith('Pr'));
const group = (node, tag) => {
    const v = child(node, tag);
    if (!v) throw new Error('Thiếu thành phần m:' + tag + ' trong Equation Word');
    return v;
};
const bs = String.fromCharCode(92);
const symbolTable = {
    '∞': '\\infty', '∑': '\\sum', '∏': '\\prod', '∫': '\\int', '∮': '\\oint', '∬':'\\iint', '∭':'\\iiint',
    '√': '\\sqrt{}', '≤': '\\leq', '≥': '\\geq', '≠': '\\neq', '≈': '\\approx',
    '×': '\\times', '÷': '\\div', '·': '\\cdot', '±': '\\pm', '∓': '\\mp',
    '→': '\\to', '←': '\\leftarrow', '↔': '\\leftrightarrow', '⇒': '\\Rightarrow',
    '∈': '\\in', '∉': '\\notin', '∩': '\\cap', '∪': '\\cup', '⊂': '\\subset',
    '∖': '\\setminus', '∣': '\\mid',
    '⊆': '\\subseteq', '⊥': '\\perp', '∥': '\\parallel', '∠': '\\angle',
    '°': '°', '∂': '\\partial', '∇': '\\nabla', '∀': '\\forall',
    '∃': '\\exists', '∅': '\\emptyset',
    'α': '\\alpha', 'β': '\\beta', 'γ': '\\gamma', 'δ': '\\delta',
    'ε': '\\varepsilon', 'ϵ':'\\epsilon', 'ζ': '\\zeta', 'η': '\\eta', 'θ': '\\theta',
    'ι': '\\iota', 'κ': '\\kappa', 'λ': '\\lambda', 'μ': '\\mu',
    'ν': '\\nu', 'ξ': '\\xi', 'π': '\\pi', 'ρ': '\\rho',
    'σ': '\\sigma', 'τ': '\\tau', 'υ': '\\upsilon',
    'φ': '\\varphi', 'ϕ':'\\phi', 'χ': '\\chi', 'ψ': '\\psi', 'ω': '\\omega',
    'Γ': '\\Gamma', 'Δ': '\\Delta', 'Θ': '\\Theta', 'Λ': '\\Lambda',
    'Ξ': '\\Xi', 'Π': '\\Pi', 'Σ': '\\Sigma', 'Φ': '\\Phi',
    'Ψ': '\\Psi', 'Ω': '\\Omega'
};

const escapeTextRun = value => String(value).replace(/[\\{}%#$&_~^]/g, char =>
    ({'\\':'\\textbackslash{}','~':'\\textasciitilde{}','^':'\\textasciicircum{}'}[char] || '\\'+char));
const escapeMathRun = value => String(value).replace(/[\\{}%#$&_~^∞∑∏∫∮∬∭√≤≥≠≈×÷·±∓→←↔⇒∈∉∩∪⊂⊆⊥∥∖∣∠°∂∇∀∃∅α-ωϕϵΓΔΘΛΞΠΣΦΨΩ]/gu,
    char => (symbolTable[char] ? symbolTable[char] + (/^\\[A-Za-z]+$/.test(symbolTable[char]) ? '{}' : '') : null) || (char === bs ? '\\backslash ' :
        char === '{' ? '\\{' : char === '}' ? '\\}' :
        char === '^' ? '\\hat{}' : char === '_' ? '\\_' :
        char === '~' ? '\\sim ' : '\\' + char));
const mathScriptCommands = Object.freeze({
    'double-struck':'\\mathbb',
    script:'\\mathcal',
    fraktur:'\\mathfrak',
    'sans-serif':'\\mathsf',
    monospace:'\\mathtt'
});

/**
 * OMML m:scr applies a mathematical alphabet to eligible ASCII characters in
 * the run; operators/punctuation in that same run keep their ordinary meaning.
 * Microsoft Word can omit m:sty on these runs and can group e.g. "∈Z∣-" or
 * "∈N" into one m:r. Transform only ASCII alphanumerics and preserve supported
 * operators exactly; do not reinterpret non-ASCII letters under a script.
 */
function renderMathScriptRun(raw, script, style) {
    const command=mathScriptCommands[script];
    if(!command || (style && style!=='p')) {
        throw new Error('Kiểu chữ toán học cần xác minh: '+script+' / '+(style||'default'));
    }
    let result='', ascii='';
    const flush=()=>{
        if(!ascii)return;
        result+=command+'{'+ascii+'}';
        ascii='';
    };
    for(const ch of Array.from(raw)) {
        if(/^[A-Za-z0-9]$/.test(ch)) {
            ascii+=ch;
            continue;
        }
        flush();
        // A scripted non-ASCII letter/number may carry a distinct mathematical
        // alphabet meaning that cannot be reconstructed safely from this subset.
        if(/[\p{L}\p{N}]/u.test(ch)) {
            throw new Error('Ký tự Unicode trong kiểu chữ toán học cần xác minh: '+ch);
        }
        result+=escapeMathRun(ch);
    }
    flush();
    return result;
}

const delimiters = open => {
    const map = { '{': '\\{', '}': '\\}', '⟨': '\\langle', '⟩': '\\rangle', '⌊': '\\lfloor', '⌋': '\\rfloor', '⌈': '\\lceil', '⌉': '\\rceil' };
    return open === '' ? '.' : map[open] || open || '.';
};
const mAttr = (node, prop, attribute, fallback) => {
    const p = child(node, prop);
    return attr(p ? child(p, attribute) : null, 'val') ?? fallback;
};
// CT_Char distinguishes an omitted element (the OOXML default) from a
// present element without @val (an explicitly absent character).
const mChar = (node, prop, attribute, fallback) => {
    const element = child(child(node, prop), attribute);
    return element ? (attr(element, 'val') ?? '') : fallback;
};
const enabled = node => node && !['0','false','off'].includes(attr(node, 'val'));
const rejectProperties = (node, propertyName, unsupported) => {
    const properties = child(node, propertyName);
    for (const name of unsupported) {
        if (enabled(child(properties, name))) throw new Error('Thuộc tính Office Math cần xác minh: m:' + name);
    }
};
/**
 * Reverse only the ruled-matrix representation emitted by our Word exporter.
 * A partial border on an arbitrary expression is not an array rule. Require
 * complete row/column rules and explicit column alignments before unwrapping
 * the boxes; otherwise the ordinary converter keeps the object in review.
 */
function readRuledMatrix(node, rows, next) {
    const width=rows[0].length;
    if(width>64||rows.length>256)return null;
    const styles=[];
    for(const column of children(child(child(node,'mPr'),'mcs'),'mc')) {
        const properties=child(column,'mcPr');
        const count=Number(attr(child(properties,'count'),'val'));
        const align={left:'l',center:'c',right:'r'}[attr(child(properties,'mcJc'),'val')];
        if(!Number.isInteger(count)||count<1||count>width||!align)return null;
        styles.push(...Array(count).fill(align));
    }
    if(styles.length!==width)return null;
    let boxed=0;
    const cells=rows.map(row=>row.map(cell=>{
        const content=mathChildren(cell);
        if(content.length!==1||nameOf(content[0])!=='borderBox') {
            return {node:cell,top:false,bottom:false,left:false,right:false};
        }
        const box=content[0],properties=child(box,'borderBoxPr');
        const known=['hideTop','hideBot','hideLeft','hideRight','strikeH','strikeV','strikeBLTR','strikeTLBR','ctrlPr'];
        if(elements(properties).some(p=>!known.includes(nameOf(p))))return null;
        if(['strikeH','strikeV','strikeBLTR','strikeTLBR'].some(p=>enabled(child(properties,p))))return null;
        if(mathChildren(box).length!==1||!child(box,'e'))return null;
        boxed++;
        return {node:child(box,'e'),top:!enabled(child(properties,'hideTop')),
            bottom:!enabled(child(properties,'hideBot')),left:!enabled(child(properties,'hideLeft')),
            right:!enabled(child(properties,'hideRight'))};
    }));
    if(!boxed||cells.some(row=>row.some(cell=>!cell||cell.left)))return null;
    const top=cells[0][0].top;
    if(cells[0].some(cell=>cell.top!==top)||cells.slice(1).some(row=>row.some(cell=>cell.top)))return null;
    const bottom=cells.map(row=>row[0].bottom);
    if(cells.some((row,i)=>row.some(cell=>cell.bottom!==bottom[i])))return null;
    const right=cells[0].map(cell=>cell.right);
    if(cells.some(row=>row.some((cell,j)=>cell.right!==right[j])))return null;
    if(!top&&!bottom.some(Boolean)&&!right.some(Boolean))return null;
    const values=cells.map(row=>row.map(cell=>next(cell.node)));
    // The current editable-array writer splits literal cell/row separators.
    // A nested matrix or literal ampersand would therefore lose its rules;
    // hold it for review instead of handing it to that writer as equivalent.
    if(values.some(row=>row.some(value=>value.includes('&')||value.includes('\\\\'))))return null;
    const spec=styles.map((style,j)=>style+(right[j]?'|':'')).join('');
    let body=top?'\\hline ':'';
    for(let i=0;i<cells.length;i++) {
        body+=values[i].map(value=>value.trim()?value:'').join(' & ');
        if(i<cells.length-1||bottom[i])body+=' \\\\ ';
        if(bottom[i])body+='\\hline ';
    }
    return '\\begin{array}{'+spec+'}'+body+'\\end{array}';
}

/**
 * Reverse native Word Math reaction arrows without losing the *spatial*
 * meaning of m:limUpp / m:limLow. These nodes are limits centered over
 * and under an arrow, NOT the arrow's exponent/subscript.
 *
 * Only decode complete annotated chemical reactions of confidently supported
 * OMML shapes. Otherwise hold the Equation for teacher review; do not guess.
 * Word exporter uses the same \ce{... ->[t^\circ] ...} semantics.
 */
const CHEM_ARROW_OPERATORS = Object.freeze({
    '⟶':'->', '→':'->', '⟵':'<-', '←':'<-',
    '⟷':'<->', '↔':'<->', '⇌':'<=>'
});
const chemArrow = node => {
    if(nameOf(node)!=='r')return null;
    const ts=children(node,'t');
    if(ts.length!==1)return null;
    const op=textOf(ts[0]);
    return Object.hasOwn(CHEM_ARROW_OPERATORS,op)?CHEM_ARROW_OPERATORS[op]:null;
};
const onlyMathChild=node=>{
    const components=mathChildren(node);
    return components.length===1?components[0]:null;
};
function arrowBase(node) {
    if(!node)return null;
    const kind=nameOf(node);
    if(kind==='limLow') {
        const base=arrowBase(group(node,'e'));
        if(!base||base.below!==null||base.above!==null)return null;
        return {...base,below:group(node,'lim')};
    }
    if(kind==='e'||kind==='oMath')return arrowBase(onlyMathChild(node));
    const operator=chemArrow(node);
    return operator?{operator,above:null,below:null}:null;
}
function markedReaction(node) {
    if(!['limUpp','limLow'].includes(nameOf(node)))return null;
    const base=arrowBase(group(node,'e'));
    if(!base)return null;
    if(nameOf(node)==='limUpp') {
        if(base.above!==null)return null;
        return {...base,above:group(node,'lim')};
    }
    if(base.below!==null)return null;
    return {...base,below:group(node,'lim')};
}
function hasNativeReactionLimit(node) {
    return [...descendants(node,'limUpp'),...descendants(node,'limLow')]
        .some(item=>markedReaction(item)!==null);
}
const chemText = input => {
    const raw=String(input);
    if(!raw)return '';
    if(raw.includes('\\')||/[{}[\]$]/.test(raw))
        throw new Error('Ký tự điều kiện hóa học Word cần xác minh');
    // The broad Unicode range À-ỹ also contains GREEK letters. Decode
    // Greek symbols before choosing Vietnamese plain-text formatting.
    const greek={'ν':'\\nu','Δ':'\\Delta','α':'\\alpha','β':'\\beta','γ':'\\gamma'};
    if(/^[A-Za-z\\sνΔαβγ]+$/u.test(raw) && /[νΔαβγ]/u.test(raw))
        return Array.from(raw,ch=>greek[ch]||ch).join('');
    if(/[À-ỹ]/u.test(raw))return '\\text{'+escapeTextRun(raw)+'}';
    return Array.from(raw,ch=>greek[ch]||ch).join('');
};
function nativeChemistry(node, depth=0) {
    if(depth>70)throw new Error('Phương trình hóa học Word quá sâu');
    if(!node)throw new Error('Thiếu thành phần phương trình hóa học');
    const kind=nameOf(node);
    const decode=n=>nativeChemistry(n,depth+1);
    const block=n=>mathChildren(n).map(decode).join('');
    if(['oMath','oMathPara','e','sub','sup','lim'].includes(kind))return block(node);
    if(kind==='r') {
        const styles=child(node,'rPr');
        if(elements(styles).some(property=>!['sty','nor'].includes(nameOf(property))))
            throw new Error('Kiểu chữ trong phương trình hóa học Word chưa xác minh');
        const style=attr(child(styles,'sty'),'val');
        if(style&&!['p','i'].includes(style))
            throw new Error('Kiểu chữ phương trình hóa học Word chưa được hỗ trợ');
        const runs=children(node,'t');
        if(!runs.length)throw new Error('Ký hiệu Equation bị thiếu');
        return runs.map(n=>chemText(textOf(n))).join('');
    }
    if(kind==='sSub') {
        const base=decode(group(node,'e'));
        const sub=decode(group(node,'sub'));
        if(!base||!sub)throw new Error('Chỉ số hóa học Word bị thiếu');
        // Actual subscript digits on elements/groups are stoichiometric.
        if(/^\d+$/.test(sub))return base+sub;
        return base+'_{'+sub+'}';
    }
    if(kind==='sSup') {
        const base=decode(group(node,'e')),sup=decode(group(node,'sup'));
        if(!base||!sup)throw new Error('Chỉ số trên hóa học Word bị thiếu');
        if(sup==='°')return base+'^{\\circ}';
        return base+'^{'+sup.trim()+'}';
    }
    if(kind==='sSubSup') {
        const base=decode(group(node,'e'));
        const sub=decode(group(node,'sub')),sup=decode(group(node,'sup'));
        if(!base||!sub||!sup)throw new Error('Chỉ số hỗn hợp hóa học Word bị thiếu');
        return base+'_{'+sub+'}^{'+sup+'}';
    }
    if(kind==='sPre') {
        const base=decode(group(node,'e'));
        return '^{'+decode(group(node,'sup'))+'}_{'+decode(group(node,'sub'))+'}'+base;
    }
    if(kind==='limUpp'||kind==='limLow') {
        const arrow=markedReaction(node);
        if(!arrow)throw new Error('Mũi tên điều kiện trong Word chưa được nhận diện chắc chắn');
        const top=arrow.above?decode(arrow.above):'';
        const bottom=arrow.below?decode(arrow.below):'';
        if(top.includes('[')||top.includes(']')||bottom.includes('[')||bottom.includes(']'))
            throw new Error('Điều kiện phản ứng có dấu ngoặc chưa thể chuyển đổi an toàn');
        if(!top.trim()&&!bottom.trim())
            throw new Error('Không tìm thấy điều kiện bên trên hoặc dưới mũi tên');
        return arrow.operator+(top?'['+top+']':(bottom?'[]':''))+
            (bottom?'['+bottom+']':'');
    }
    if(kind==='d') {
        const open=mChar(node,'dPr','begChr','(');
        const close=mChar(node,'dPr','endChr',')');
        const bases=children(node,'e');
        if(bases.length!==1||!['(', '['].includes(open)||
            ![')',']'].includes(close))throw new Error('Nhóm hóa học Word không hỗ trợ');
        return open+decode(bases[0])+close;
    }
    throw new Error('Thành phần phương trình hóa học Word chưa được hỗ trợ: m:'+kind);
}
function nativeChemicalReaction(mathNode) {
    const source=nativeChemistry(mathNode).trim();
    if(!source||!/(?:->|<-|<=>|<->)\[/.test(source))
        throw new Error('Không thể xác minh vị trí điều kiện phản ứng hóa học');
    if(source.length>8000)throw new Error('Phương trình hóa học Word quá dài');
    return '\\ce{'+source+'}';
}

function omml(node, depth = 0) {
    if (!node) throw new Error('Thiếu phần tử Equation');
    if (depth > 70) throw new Error('Độ sâu công thức vượt giới hạn an toàn');
    const n = nameOf(node);
    const next = x => omml(x, depth + 1);
    const all = x => mathChildren(x).map(next).join('');
    const val = (parent, tag) => next(group(parent, tag));
    switch(n) {
        case 'oMath': case 'oMathPara': case 'e': case 'num': case 'den':
        case 'sub': case 'sup': case 'deg': case 'fName':
            return all(node);
        case 'box':
            rejectProperties(node, 'boxPr', ['opEmu','diff']);
            return all(node);
        case 'r': {
            const parts = children(node, 't');
            if (!parts.length) throw new Error('Ký hiệu trong Equation Word không có nội dung m:t');
            const raw=parts.map(textOf).join('');
            const properties=child(node,'rPr');
            rejectProperties(node, 'rPr', ['lit']);
            const style=attr(child(properties,'sty'),'val');
            const script=attr(child(properties,'scr'),'val') || 'roman';
            if(enabled(child(properties,'nor')) || (style==='p' && /\s/u.test(raw))) {
                if(script!=='roman' || (style && style!=='p')) {
                    throw new Error('Văn bản thường có kiểu chữ toán kết hợp cần xác minh');
                }
                return '\\text{'+escapeTextRun(raw)+'}';
            }
            if(raw.includes('\\'))throw new Error('Equation chứa backslash dạng ký tự, không được tự hiểu là lệnh LaTeX');
            if(/[\^√]/u.test(raw))throw new Error('Equation chứa ký hiệu tuyến tính cần xác minh, không tự đổi thành cấu trúc toán');
            const escaped=escapeMathRun(raw);
            if(script!=='roman') {
                return renderMathScriptRun(raw,script,style);
            }
            if(style==='b' || style==='bi') {
                if(style==='b' && !/^[A-Za-z0-9]+$/.test(raw))throw new Error('Ký hiệu in đậm đứng cần xác minh trước khi đổi LaTeX');
                return (style==='b'?'\\mathbf':'\\boldsymbol')+'{'+escaped+'}';
            }
            if(style && !['p','i'].includes(style))throw new Error('Kiểu Office Math chưa hỗ trợ: '+style);
            // Word's m:sty="p" marks upright symbols. Preserve
            // chemical element symbols and scientific units as roman math.
            if(style==='p' && /[A-Za-z]/.test(raw))return '\\mathrm{'+escaped+'}';
            return escaped;
        }
        case 't': return escapeMathRun(textOf(node));
        case 'f': {
            const type=mAttr(node,'fPr','type','bar');
            if(type!=='bar')throw new Error('Dạng phân số Word chưa chuyển đổi độc lập: '+type);
            return '\\frac{' + val(node, 'num') + '}{' + val(node, 'den') + '}';
        }
        case 'sSup': return '{' + val(node, 'e') + '}^{' + val(node, 'sup') + '}';
        case 'sSub': return '{' + val(node, 'e') + '}_{' + val(node, 'sub') + '}';
        case 'sSubSup': return '{' + val(node, 'e') + '}_{' + val(node, 'sub') + '}^{' + val(node, 'sup') + '}';
        case 'rad': {
            const index = child(node, 'deg');
            const root = val(node, 'e');
            const deg = index ? next(index) : '';
            if(deg && enabled(child(child(node,'radPr'),'degHide'))) {
                throw new Error('Căn Word chứa bậc căn bị ẩn cần xác minh');
            }
            return deg ? '\\sqrt[' + deg + ']{' + root + '}' : '\\sqrt{' + root + '}';
        }
        case 'd': {
            const open = mChar(node, 'dPr', 'begChr', '(');
            const close = mChar(node, 'dPr', 'endChr', ')');
            const separator = mChar(node, 'dPr', 'sepChr', '|');
            const bases=children(node,'e');
            // A no-bar fraction inside exactly one pair of parentheses is
            // the binomial object. A bare noBar stack must never become a/b.
            const firstBase=mathChildren(bases[0]);
            if(open==='(' && close===')' && bases.length===1 && firstBase.length===1 &&
                nameOf(firstBase[0])==='f' && mAttr(firstBase[0],'fPr','type','bar')==='noBar') {
                return '\\binom{'+val(firstBase[0],'num')+'}{'+val(firstBase[0],'den')+'}';
            }
            const values = bases.map(next);
            if (!values.length) throw new Error('Dấu ngoặc Equation không có nội dung');
            return '\\left' + delimiters(open) + values.join(separator==='│'?'|':escapeMathRun(separator)) + '\\right' + delimiters(close);
        }
        case 'm': {
            const rows = children(node, 'mr').map(row => children(row, 'e'));
            if (!rows.length || !rows[0].length || rows.some(row => row.length !== rows[0].length)) {
                throw new Error('Ma trận Word thiếu hàng hoặc số cột không đồng đều');
            }
            const ruled=readRuledMatrix(node,rows,next);
            if(ruled)return ruled;
            return '\\begin{matrix}' + rows.map(row => row.map(next).join(' & ')).join(' \\\\ ') + '\\end{matrix}';
        }
        case 'eqArr': {
            const rows = children(node, 'e').map(next);
            if (!rows.length) throw new Error('Equation nhiều dòng trống');
            return '\\begin{aligned}' + rows.join(' \\\\ ') + '\\end{aligned}';
        }
        case 'nary': {
            const chr = mChar(node, 'naryPr', 'chr', '∫');
            const mapped = symbolTable[chr];
            if (!mapped || !['\\sum','\\prod','\\int','\\oint','\\iint','\\iiint'].includes(mapped)) {
                throw new Error('Toán tử n-ary Word chưa được hỗ trợ: ' + chr);
            }
            const lower = child(node, 'sub'), upper = child(node, 'sup');
            for(const [name,argument] of [['subHide',lower],['supHide',upper]]) {
                if(enabled(child(child(node,'naryPr'),name)) && argument && textOf(argument).trim()) {
                    throw new Error('Giới hạn toán tử Word bị ẩn cần xác minh: '+name);
                }
            }
            return mapped + (lower ? '_{' + next(lower) + '}' : '') +
                (upper ? '^{' + next(upper) + '}' : '') + ' ' + val(node, 'e');
        }
        case 'func': {
            const fn = val(node, 'fName').replace(/\s+/g, '').trim();
            const standard = ['sin','cos','tan','cot','log','ln','lim','min','max','exp'].includes(fn)
                ? '\\' + fn : '\\operatorname{' + fn + '}';
            return standard + ' ' + val(node, 'e');
        }
        case 'limLow': return '{' + val(node, 'e') + '}_{' + val(node, 'lim') + '}';
        case 'limUpp': return '{' + val(node, 'e') + '}^{' + val(node, 'lim') + '}';
        case 'lim': return all(node);
        case 'acc': {
            const char = mChar(node, 'accPr', 'chr', '̂');
            const accents = { '̂': '\\hat', '̄': '\\bar', '̃': '\\tilde', '⃗': '\\vec', '̇': '\\dot', '̈': '\\ddot', '→': '\\vec', '¯': '\\bar' };
            if (!accents[char]) throw new Error('Dấu toán học chưa hỗ trợ: ' + char);
            return accents[char] + '{' + val(node, 'e') + '}';
        }
        case 'bar': {
            const pos = mAttr(node, 'barPr', 'pos', 'top');
            return (pos === 'bot' ? '\\underline{' : '\\overline{') + val(node, 'e') + '}';
        }
        case 'groupChr': {
            const pos = mAttr(node, 'groupChrPr', 'pos', 'bot');
            const chr = mChar(node,'groupChrPr','chr','⏟');
            const commands = { 'top:⏞':'\\overbrace', 'bot:⏟':'\\underbrace',
                'top:→':'\\overrightarrow', 'top:←':'\\overleftarrow', 'top:↔':'\\overleftrightarrow' };
            const command=commands[pos+':'+chr];
            if(!command)throw new Error('Ký hiệu nhóm Word cần xác minh: '+chr+' / '+pos);
            return command+'{'+val(node,'e')+'}';
        }
        case 'borderBox':
            rejectProperties(node,'borderBoxPr',['hideTop','hideBot','hideLeft','hideRight','strikeH','strikeV','strikeBLTR','strikeTLBR']);
            return '\\boxed{' + val(node, 'e') + '}';
        case 'sPre':
            return '{}_{' + val(node, 'sub') + '}^{' + val(node, 'sup') + '}' + val(node, 'e');
        default:
            throw new Error('Cấu trúc Office Math chưa được hỗ trợ: m:' + n);
    }
}
export function convertOmmlToLatex(mathNode) {
    // Reaction arrow annotations are centered OMML limits: reconstruct
    // mhchem syntax instead of flattening them into right-hand exponents.
    if(hasNativeReactionLimit(mathNode)) return nativeChemicalReaction(mathNode);
    const latex = omml(mathNode).trim();
    if (!latex) throw new Error('Công thức Equation không có ký hiệu');
    return latex;
}
function parseXml(xml, path) {
    if (xml.length > MAX_PART_BYTES) throw new Error('Tệp XML trong DOCX quá lớn: ' + path);
    if(/<!DOCTYPE|<!ENTITY/i.test(xml))throw new Error('DOCX chứa DTD/ENTITY XML không an toàn: '+path);
    let errors = [];
    const dom = new DOMParser({
        onError(level, message) { if (level === 'error' || level === 'fatalError') errors.push(message); }
    }).parseFromString(xml, 'application/xml');
    if (!dom?.documentElement || errors.length || nameOf(dom.documentElement) === 'parsererror') {
        throw new Error('XML Word không hợp lệ tại ' + path + ': ' + errors.slice(0,2).join('; '));
    }
    return dom;
}
function imageMime(path) {
    const extension = String(path).split('.').pop()?.toLowerCase();
    return { png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', webp:'image/webp', bmp:'image/bmp' }[extension];
}
async function loadRelationships(zip) {
    const file = zip.file('word/_rels/document.xml.rels');
    const relationships = new Map();
    if (!file) return relationships;
    const xml = parseXml(await file.async('string'), 'word/_rels/document.xml.rels');
    for (const link of descendants(xml, 'Relationship')) {
        const id = attr(link, 'Id'), target = attr(link, 'Target');
        const type = attr(link, 'Type');
        if (!id || !target || !String(type).endsWith('/image')) continue;
        // External targets and path traversal are never followed.
        if (attr(link, 'TargetMode') === 'External' || /^[a-z]+:/i.test(target)) continue;
        const parts = [];
        for (const piece of ('word/' + target.replace(/\\/g,'/')).split('/')) {
            if (piece === '.' || !piece) continue;
            if (piece === '..') parts.pop(); else parts.push(piece);
        }
        const resolved = parts.join('/');
        if (resolved.startsWith('word/media/')) relationships.set(id, resolved);
    }
    return relationships;
}
const traverseChildren = (node, visit) => { for (const c of elements(node)) visit(c); };
function countEmbeddedObjects(body) {
    return descendants(body, 'OLEObject').length + descendants(body, 'object').filter(n => !descendants(n,'OLEObject').length).length;
}

/**
 * Returns exact paragraph-ordered text lines, optional images, and formula
 * records with original OMML. Formula tokens are not approved content.
 */

/**
 * Resolve the effective Word text formatting in OOXML precedence:
 * document defaults -> basedOn paragraph style -> basedOn character style -> run rPr.
 * pPr/rPr formats the paragraph mark, NOT every run in that paragraph.
 * Unknown or cyclic style references block import instead of guessing the answer.
 */
function createWordTextStyleResolver(stylesDoc, issues) {
    const styleRoot=stylesDoc ? firstDesc(stylesDoc,'styles') : null;
    const definitions=new Map(),chainCache=new Map(),warned=new Set();
    const warn=message=>{
        if(!warned.has(message)){ warned.add(message); issues.push({kind:'style',reason:message}); }
    };
    for(const node of children(styleRoot,'style')){
        const id=attr(node,'styleId');
        if(id)definitions.set(id,{
            type:attr(node,'type') || 'paragraph',
            basedOn:attr(child(node,'basedOn'),'val'),
            rPr:child(node,'rPr')
        });
    }
    function properties(rPr){
        const result={};
        if(!rPr)return result;
        const underline=child(rPr,'u');
        if(underline){
            const value=String(attr(underline,'val')??'single').toLowerCase();
            const allowed=['single','words','double','thick','dotted','dottedheavy',
                'dash','dashedheavy','dashlong','dashlongheavy','dotdash',
                'dashdotheavy','dotdotdash','dashdotdotheavy','wave','wavyheavy','wavydouble'];
            if(['none','false','off','0'].includes(value))result.underline=false;
            else if(allowed.includes(value))result.underline=true;
            else warn('Chưa hỗ trợ kiểu gạch chân Word: '+value);
        }
        const b=child(rPr,'b');
        if(b){
            const value=String(attr(b,'val')??'true').toLowerCase();
            if(['true','on','1',''].includes(value))result.bold=true;
            else if(['false','off','0'].includes(value))result.bold=false;
            else warn('Chưa hỗ trợ giá trị w:b trong Word: '+value);
        }
        // w:bCs controls only complex-script glyphs. For Latin/Vietnamese
        // text it is NOT an alternative to w:b and must not block import.
        // Carry provenance to the actual text run before raising a warning.
        if(child(rPr,'bCs')&&!b)result.complexScriptBoldOnly=true;
        const position=attr(child(rPr,'vertAlign'),'val');
        if(position){
            if(['subscript','superscript','baseline'].includes(position))result.position=position;
            else warn('Chưa hỗ trợ thuộc tính vị trí chữ Word: '+position);
        }
        return result;
    }
    function styleChain(id,type,seen=new Set()){
        if(!id)return [];
        const key=type+':'+id;
        if(chainCache.has(key))return chainCache.get(key);
        const style=definitions.get(id);
        if(!style||style.type!==type){
            warn('Không xác minh được kiểu Word '+type+': '+id);
            return [];
        }
        if(seen.has(key)){
            warn('Chu trình kế thừa Word style: '+id);
            return [];
        }
        seen.add(key);
        const chain=[...styleChain(style.basedOn,type,seen),properties(style.rPr)];
        seen.delete(key);
        chainCache.set(key,chain);
        return chain;
    }
    const defaults=properties(child(child(firstDesc(styleRoot,'docDefaults'),'rPrDefault'),'rPr'));
    return (paragraph,run)=>{
        const runProps=child(run,'rPr');
        const paragraphStyle=attr(child(child(paragraph,'pPr'),'pStyle'),'val');
        const charStyle=attr(child(runProps,'rStyle'),'val');
        const current={...defaults};
        // Word style w:b is a TOGGLE: repeated bold in the basedOn chain
        // reverses the inherited state. Direct run w:b is an absolute override.
        for(const style of [
            ...styleChain(paragraphStyle,'paragraph'),
            ...styleChain(charStyle,'character')
        ]){
            if(style.bold===true)current.bold=!Boolean(current.bold);
            if(Object.hasOwn(style,'underline'))current.underline=style.underline;
            if(Object.hasOwn(style,'position'))current.position=style.position;
            if(Object.hasOwn(style,'complexScriptBoldOnly'))current.complexScriptBoldOnly=style.complexScriptBoldOnly;
        }
        const effective={...current,...properties(runProps)};
        if(effective.complexScriptBoldOnly && !effective.bold &&
            /[\u0590-\u08ff\u0900-\u0dff\u0e00-\u0eff]/u.test(textOf(run))) {
            warn('Word chỉ có w:bCs (chữ phức hợp) mà thiếu w:b; cần kiểm chứng chữ in đậm của đoạn văn bản phức hợp.');
        }
        return effective;
    };
}

export async function inspectScientificDocx(arrayBuffer) {
    const inputLength = arrayBuffer?.byteLength ?? arrayBuffer?.length ?? 0;
    if (!inputLength || inputLength > MAX_DOCX_BYTES) throw new Error('File DOCX vượt giới hạn 24 MB hoặc rỗng.');
    const zip = await JSZip.loadAsync(arrayBuffer, { checkCRC32: true });
    const names = Object.keys(zip.files);
    if (names.length > MAX_PARTS) throw new Error('DOCX có quá nhiều thành phần.');
    let unpacked = 0;
    for (const entry of Object.values(zip.files)) {
        if (entry.dir) continue;
        unpacked += Number(entry._data?.uncompressedSize || 0);
        if (unpacked > MAX_DECOMPRESSED_BYTES) throw new Error('DOCX vượt giới hạn dữ liệu giải nén an toàn.');
    }
    const documentPart = zip.file('word/document.xml');
    if (!documentPart) throw new Error('DOCX không chứa word/document.xml');
    const documentXml = await documentPart.async('string');
    const dom = parseXml(documentXml, 'word/document.xml');
    const body = firstDesc(dom, 'body');
    if (!body) throw new Error('Word không có phần nội dung chính.');
    const rels = await loadRelationships(zip);
    const serializer = new XMLSerializer();
    const formulas = [], issues = [], lines = [];
    const stylePart=zip.file('word/styles.xml');
    const styleDoc=stylePart ? parseXml(await stylePart.async('string'),'word/styles.xml') : null;
    const wordTextStyle=createWordTextStyleResolver(styleDoc,issues);
    let imageCount = 0, paragraphCount = 0;

    const addEquation = mathNode => {
        const token = '__WMATH_' + String(formulas.length + 1).padStart(6, '0') + '__';
        const originalOmml = serializer.serializeToString(mathNode);
        let latex = '', status = 'parsed', reason = '';
        try { latex = convertOmmlToLatex(mathNode); }
        catch(error) { status='review'; reason=String(error?.message || error); }
        formulas.push({ token, sourceType:'omml', originalOmml, latex, status, reason, engineVersion:WORD_IMPORT_ENGINE_VERSION });
        if (status === 'review') issues.push({ kind:'formula', token, reason });
        return token;
    };
    const addMathType = async node => {
        const xml=serializer.serializeToString(node);
        const nested=descendants(node,'OLEObject');
        const ole=nameOf(node)==='OLEObject'?node:nested[0];
        const token='__WMATH_'+String(formulas.length+1).padStart(6,'0')+'__';
        if(!ole || (nested.length>1 && nameOf(node)!=='OLEObject')) {
            return addUnsupported('Đối tượng OLE MathType có nhiều cấu trúc chưa xác minh',xml);
        }
        const progId=attr(ole,'ProgID')||'';
        if(!/^(?:Equation\.(?:3|DSMT4)|MathType\..*)$/i.test(progId)){
            return addUnsupported('Đối tượng OLE không phải MathType được hỗ trợ',xml);
        }
        try {
            const id=attr(ole,'id');
            const converted=await readMathTypeRelationship(zip,id,rels.get(attr(firstDesc(node,'imagedata'),'id')));
            formulas.push({token,sourceType:'mathtype',originalOmml:converted.sourceXml,
                latex:converted.latex,status:'parsed',reason:'',
                sourcePreference:converted.sourcePreference||'ole',
                engineVersion:WORD_IMPORT_ENGINE_VERSION});
            if(converted.notice)issues.push({kind:'formula-notice',token,reason:converted.notice});
            return token;
        } catch(error) {
            return addUnsupported('MathType OLE cần đối chiếu: '+String(error?.message||error),xml);
        }
    };
    const addUnsupported = (reason, xml) => {
        const token = '__WMATH_' + String(formulas.length + 1).padStart(6,'0') + '__';
        formulas.push({ token, sourceType:'embedded', originalOmml:xml, latex:'', status:'review', reason, engineVersion:WORD_IMPORT_ENGINE_VERSION });
        issues.push({kind:'formula',token,reason});
        return token;
    };
    async function loadImage(node) {
        const blip = firstDesc(node, 'blip');
        const fallback = firstDesc(node,'imagedata');
        const relId = attr(blip, 'embed') || attr(fallback, 'id');
        const path = rels.get(relId);
        if (!path || !zip.file(path)) {
            issues.push({kind:'image',reason:'Không tìm thấy tài nguyên hình ảnh: ' + (relId||'thiếu r:id')});
            return null;
        }
        const mime = imageMime(path);
        if (!mime) {
            issues.push({kind:'image',reason:'Định dạng ảnh DOCX chưa hỗ trợ: ' + path});
            return null;
        }
        const compressedImagePart=zip.file(path);
        if(Number(compressedImagePart._data?.uncompressedSize||0)>8*1024*1024){
            issues.push({kind:'image',reason:'Ảnh Word quá lớn để xử lý an toàn: '+path});
            return null;
        }
        const data = await compressedImagePart.async('base64');
        imageCount++;
        return 'data:' + mime + ';base64,' + data;
    }
    function sliceMarkedText(scan, from, to) {
        let out = '', inU = false, inB = false;
        for (let idx = from; idx < to; idx++) {
            const u = Boolean(scan.underline[idx]);
            const b = Boolean(scan.bold[idx]);
            if (inB && !b) { out += '[[/B]]'; inB = false; }
            if (inU && !u) { out += '[[/U]]'; inU = false; }
            if (!inU && u) { out += '[[U]]'; inU = true; }
            if (!inB && b) { out += '[[B]]'; inB = true; }
            out += scan.text[idx];
        }
        if (inB) out += '[[/B]]';
        if (inU) out += '[[/U]]';
        return out.trim();
    }
    async function parseParagraph(node) {
        paragraphCount++;
        const issueStart = issues.length;
        if(descendants(node,'numPr').length) issues.push({kind:'numbering',reason:'Có danh sách đánh số tự động Word; cần đối chiếu thứ tự A-D và số câu.'});
        if(descendants(node,'ins').length) issues.push({kind:'revision',reason:'Có nội dung Word Track Changes chưa được chấp nhận trước import.'});
        const tokens = [];
        const mark = n => {
            const props=wordTextStyle(node,n);
            let start='',end='';
            if(props.underline) {start+='[[U]]';end='[[/U]]'+end;}
            if(props.bold) {start+='[[B]]';end='[[/B]]'+end;}
            if(props.position==='subscript'||props.position==='superscript'){
                const tag=props.position==='subscript'?'sub':'sup';
                start+='<'+tag+'>';end='</'+tag+'>'+end;
            }
            return {start,end,props};
        };
        async function visit(n) {
            const k=nameOf(n);
            if (k==='oMath' || k==='oMathPara') { tokens.push({type:'text',text:addEquation(n)}); return; }
            if (k==='t' && nameOf(n.parentNode)==='r') {
                const style=mark(n.parentNode);
                tokens.push({type:'text',text:style.start + textOf(n) + style.end});
                return;
            }
            if (k==='tab') { tokens.push({type:'text',text:'\t'}); return; }
            if (k==='br' || k==='cr') { tokens.push({type:'newline'}); return; }
            if(k==='object' || k==='OLEObject') {
                tokens.push({type:'text',text:await addMathType(n)});
                return;
            }
            if (k==='drawing' || k==='pict') {
                // Word MathType commonly stores a bitmap/WMF preview beside
                // the OLE source. Never import that preview as another image.
                if(descendants(n,'OLEObject').length) {
                    tokens.push({type:'text',text:await addMathType(n)});
                    return;
                }
                if(k==='pict' && descendants(n,'OLEObject').length) return;
                const image=await loadImage(n);
                if(image) {
                    const runNode = nameOf(n.parentNode)==='r' ? n.parentNode : n;
                    const props = wordTextStyle(node, runNode);
                    tokens.push({
                        type:'image',
                        src:image,
                        underline:Boolean(props.underline),
                        bold:Boolean(props.bold)
                    });
                }
                return;
            }
            if (k==='del' || k==='delText') {
                issues.push({kind:'revision',reason:'Tài liệu còn theo dõi thay đổi (Word Track Changes). Hãy chấp nhận/từ chối trước khi import.'});
                return;
            }
            if (k==='sym') {
                tokens.push({type:'text',text:addUnsupported('Ký tự Symbol Font chưa được ánh xạ chắc chắn',serializer.serializeToString(n))});
                return;
            }
            if (k==='instrText' || k==='fldChar') {
                issues.push({kind:'field',reason:'Có trường Word (field code) cần kiểm tra; không suy đoán kết quả.'});
                return;
            }
            if (k==='AlternateContent' || k==='altChunk' || k==='moveFrom' || k==='moveTo') {
                issues.push({kind:'structure',reason:'Nội dung Word chưa được xác minh: '+k+'. Không tự bỏ hoặc ghép các phiên bản thay thế.'});
                return;
            }
            if (k==='sdt') {
                const content=child(n,'sdtContent');
                if(!content)issues.push({kind:'structure',reason:'Content control Word thiếu phần nội dung.'});
                else for(const c of elements(content))await visit(c);
                return;
            }
            for (const c of elements(n)) await visit(c);
        }
        for(const part of elements(node)) await visit(part);

        // Split tokens into visual lines at <w:br/> / <w:cr/> or literal newlines
        const rawVisualLines = [[]];
        for (const tok of tokens) {
            if (tok.type === 'newline') {
                rawVisualLines.push([]);
            } else if (tok.type === 'text' && tok.text.includes('\n')) {
                const subParts = tok.text.split(/\r?\n/);
                for (let idx = 0; idx < subParts.length; idx++) {
                    if (idx > 0) rawVisualLines.push([]);
                    if (subParts[idx]) {
                        rawVisualLines[rawVisualLines.length - 1].push({ type: 'text', text: subParts[idx] });
                    }
                }
            } else {
                rawVisualLines[rawVisualLines.length - 1].push(tok);
            }
        }

        const baseParaIssues = issues.slice(issueStart).filter(x=>['image','numbering','field','style','table'].includes(x.kind));
        let attachedBaseIssues = false;

        for (const lineTokens of rawVisualLines) {
            let textAcc = '';
            let plainLen = 0;
            const lineImages = [];
            let prevWasImage = false;

            for (const tok of lineTokens) {
                if (tok.type === 'text') {
                    const cleanTok = stripWordImportMarks(tok.text);
                    // Always keep at least one whitespace character between an inline image
                    // and subsequent non-whitespace text so image positions stay strictly
                    // inside the preceding segment even if the author typed 0 spaces
                    // (e.g. "A. Hình 1[Ảnh A]B. Hình 2[Ảnh B]" or "A.[Ảnh A]<u>B</u>.[Ảnh B]").
                    if (prevWasImage && cleanTok.length > 0 && !/^[\s\u00A0]/.test(cleanTok)) {
                        textAcc += ' ';
                        plainLen += 1;
                    }
                    textAcc += tok.text;
                    plainLen += cleanTok.length;
                    if (cleanTok.trim().length > 0) {
                        prevWasImage = false;
                    }
                } else if (tok.type === 'image') {
                    lineImages.push({
                        src: tok.src,
                        pos: plainLen,
                        underline: tok.underline,
                        bold: tok.bold
                    });
                    prevWasImage = true;
                }
            }

            const trimmedFull = textAcc.trim();
            if (!trimmedFull && lineImages.length === 0) continue;

            if (lineImages.length === 0) {
                // Even without images, if a line starts with "Câu X:" or options and has inline
                // options or inline "Đáp án:" on the same line (e.g. "Câu 1: ...   A. 1   B. 2"),
                // split "Câu X: ..." from the first option and split inline "Đáp án:" onto its own line.
                const scan = scanWordImportMarks(textAcc);
                if (scan.errors.length === 0) {
                    const splitMarkers = [...scan.text.matchAll(/(^|\t|[\s\u00A0]{2,})(?:([A-D])\s*[.):：]|(Đáp án\s*[:.：]))/gi)];
                    const startsWithQuestion = /^\s*Câu\s*\d+[:.：]?/i.test(scan.text);
                    const hasInlineAnswer = splitMarkers.some(m => Boolean(m[3]) && scan.text.slice(0, m.index + m[1].length).trim().length > 0);
                    if ((startsWithQuestion && splitMarkers.length > 0) || hasInlineAnswer) {
                        const boundaries = [0];
                        for (const m of splitMarkers) {
                            const b = m.index + m[1].length;
                            if (b > boundaries[boundaries.length - 1] && scan.text.slice(0, b).trim().length > 0) {
                                // Split before the first option after "Câu X:", or before inline "Đáp án:"
                                if ((startsWithQuestion && boundaries.length === 1) || Boolean(m[3])) {
                                    boundaries.push(b);
                                }
                            }
                        }
                        if (boundaries.length > 1) {
                            boundaries.push(scan.text.length);
                            for (let s = 0; s < boundaries.length - 1; s++) {
                                const segText = sliceMarkedText(scan, boundaries[s], boundaries[s + 1]);
                                if (!segText) continue;
                                const segIssues = !attachedBaseIssues ? [...baseParaIssues] : [];
                                attachedBaseIssues = true;
                                lines.push({ text: segText, image: '', images: [], lineIssues: segIssues });
                            }
                            continue;
                        }
                    }
                }
                const segIssues = !attachedBaseIssues ? [...baseParaIssues] : [];
                attachedBaseIssues = true;
                lines.push({ text: trimmedFull, image: '', images: [], lineIssues: segIssues });
                continue;
            }

            // Visual line has 1 or more images: split into logical segments by inline options A-D or "Đáp án:"
            // and attach each image to the exact segment where it appears.
            // A candidate option/answer label splits the line if preceded by start-of-line, a tab,
            // 2+ spaces, OR an inline image sitting immediately before the label (even with 0-1 spaces
            // and even when the letter and punctuation live in separate styled XML runs).
            const scan = scanWordImportMarks(textAcc);
            const boundaries = [0];
            if (scan.errors.length === 0) {
                const candidateMarkers = [...scan.text.matchAll(/(^|[\s\u00A0]+)(?:([A-D])\s*[.):：]|(Đáp án\s*[:.：]))/gi)];
                for (const m of candidateMarkers) {
                    const gapStart = m.index;
                    const ws = m[1] || '';
                    const b = gapStart + ws.length;
                    const prevB = boundaries[boundaries.length - 1];
                    const hasStandardSep = gapStart === 0 || ws.includes('\t') || ws.length >= 2;
                    const hasImageInGap = lineImages.some(im => im.pos >= gapStart && im.pos <= b);
                    if (!hasStandardSep && !hasImageInGap) continue;
                    const hasTextBefore = scan.text.slice(prevB, b).trim().length > 0;
                    const hasImageBefore = lineImages.some(im => im.pos >= prevB && im.pos < b);
                    if (b > prevB && (hasTextBefore || (prevB > 0 && hasImageBefore))) {
                        boundaries.push(b);
                    }
                }
            }
            boundaries.push(scan.text.length);

            for (let s = 0; s < boundaries.length - 1; s++) {
                const segStart = boundaries[s];
                const segEnd = boundaries[s + 1];
                const isLastSeg = s === boundaries.length - 2;
                let segText = scan.errors.length === 0
                    ? sliceMarkedText(scan, segStart, segEnd)
                    : textAcc.trim();
                const segImgs = lineImages.filter(im =>
                    im.pos >= segStart && (isLastSeg ? im.pos <= segEnd : im.pos < segEnd)
                );

                // If an image-only option had underline/bold applied on the image run itself,
                // propagate that formatting marker to the option prefix so answer detection works.
                const cleanSeg = stripWordImportMarks(segText).trim();
                if (/^[A-D]\s*[.):：]$/i.test(cleanSeg) && segImgs.length > 0) {
                    if (segImgs.some(im => im.underline) && !segText.includes('[[U]]')) {
                        segText = '[[U]]' + segText + '[[/U]]';
                    }
                    if (segImgs.some(im => im.bold) && !segText.includes('[[B]]')) {
                        segText = '[[B]]' + segText + '[[/B]]';
                    }
                }

                const segIssueList = !attachedBaseIssues ? [...baseParaIssues] : [];
                attachedBaseIssues = true;
                if (segImgs.length > 1) {
                    const multiImgIssue = { kind: 'image', reason: 'Đoạn Word có nhiều ảnh cần xác minh vị trí; không tự loại bỏ ảnh.' };
                    issues.push(multiImgIssue);
                    segIssueList.push(multiImgIssue);
                }
                const imgUrls = segImgs.map(im => im.src);
                if (segText || imgUrls.length > 0) {
                    lines.push({
                        text: segText,
                        image: imgUrls[0] || '',
                        images: imgUrls,
                        lineIssues: segIssueList
                    });
                }
            }
        }
    }
    async function parseTable(node) {
        for(const item of elements(node)) {
            if(!['tr','tblPr','tblGrid'].includes(nameOf(item))) {
                issues.push({kind:'structure',reason:'Cấu trúc hàng bảng Word chưa hỗ trợ: '+nameOf(item)});
            }
        }
        for(const row of children(node,'tr')) {
            for(const item of elements(row)) {
                if(!['tc','trPr','tblPrEx'].includes(nameOf(item))) {
                    issues.push({kind:'structure',reason:'Cấu trúc ô bảng Word chưa hỗ trợ: '+nameOf(item)});
                }
            }
            // Parse each table cell while preserving its individual lines
            const rawCells=[];
            for(const cell of children(row,'tc')) {
                const oldLines=lines.length;
                for(const item of elements(cell)) {
                    if(nameOf(item)!=='tcPr')await parseBlock(item);
                }
                const newLines=lines.splice(oldLines);
                const cellText=newLines.map(x=>x.text).filter(Boolean).join(' ').trim();
                const cellImages=newLines.flatMap(x=>x.images||[]);
                const cellIssues=newLines.flatMap(x=>x.lineIssues||[]);
                rawCells.push({
                    text:cellText,
                    images:cellImages,
                    lineIssues:cellIssues,
                    lines:newLines
                });
            }

            const nonEmptyCells = rawCells.filter(c => c.text || c.images.length > 0);
            if (nonEmptyCells.length === 0) continue;

            // Merge image-only cells (!c.text && c.images.length > 0) into their paired text/option cell
            // in the same row (e.g. side-by-side [Câu 1: ... | Ảnh] or [A. ... | Ảnh A | B. ... | Ảnh B]).
            const hasTextCell = nonEmptyCells.some(c => Boolean(c.text));
            const hasImageOnlyCell = nonEmptyCells.some(c => !c.text && c.images.length > 0);
            let effectiveCells = rawCells;

            if (hasTextCell && hasImageOnlyCell) {
                const merged = [];
                let pendingImages = [];
                let pendingIssues = [];
                for (const c of rawCells) {
                    if (!c.text && c.images.length === 0) continue;
                    if (!c.text && c.images.length > 0) {
                        if (merged.length > 0) {
                            const target = merged[merged.length - 1];
                            target.images.push(...c.images);
                            target.lineIssues.push(...c.lineIssues);
                            if (target.lines.length > 0) {
                                const firstLine = target.lines[0];
                                firstLine.images = [...(firstLine.images || []), ...c.images];
                                firstLine.image = firstLine.images[0] || '';
                                firstLine.lineIssues = [...(firstLine.lineIssues || []), ...c.lineIssues];
                            }
                        } else {
                            pendingImages.push(...c.images);
                            pendingIssues.push(...c.lineIssues);
                        }
                    } else {
                        const clonedLines = c.lines.map(l => ({
                            ...l,
                            images: [...(l.images || [])],
                            lineIssues: [...(l.lineIssues || [])]
                        }));
                        const combinedImages = [...pendingImages, ...c.images];
                        const combinedIssues = [...pendingIssues, ...c.lineIssues];
                        if (pendingImages.length > 0 && clonedLines.length > 0) {
                            clonedLines[0].images = [...pendingImages, ...(clonedLines[0].images || [])];
                            clonedLines[0].image = clonedLines[0].images[0] || '';
                            clonedLines[0].lineIssues = [...pendingIssues, ...(clonedLines[0].lineIssues || [])];
                        }
                        pendingImages = [];
                        pendingIssues = [];
                        merged.push({
                            text: c.text,
                            images: combinedImages,
                            lineIssues: combinedIssues,
                            lines: clonedLines
                        });
                    }
                }
                effectiveCells = merged;
            }

            // If after pairing image-only cells, only 1 cell remains (e.g., 2-column [Câu hỏi + A-D | Hình vẽ]),
            // emit its preserved paragraph lines in order.
            if (effectiveCells.length === 1) {
                const single = effectiveCells[0];
                if (single.lines.length > 0) {
                    for (const l of single.lines) {
                        if ((l.images || []).length > 1 && !(l.lineIssues || []).some(x => x.kind === 'image')) {
                            const imgIssue = { kind: 'image', reason: 'Ô bảng Word có nhiều ảnh cần kiểm tra vị trí.' };
                            issues.push(imgIssue);
                            l.lineIssues = [...(l.lineIssues || []), imgIssue];
                        }
                        lines.push(l);
                    }
                } else if (single.text || single.images.length > 0) {
                    const rowIssueStart = issues.length;
                    if (single.images.length > 1) {
                        issues.push({ kind: 'image', reason: 'Hàng bảng Word có nhiều ảnh cần kiểm tra vị trí.' });
                    }
                    const addedRowIssues = issues.slice(rowIssueStart);
                    lines.push({
                        text: single.text,
                        image: single.images[0] || '',
                        images: single.images,
                        lineIssues: [...single.lineIssues, ...addedRowIssues]
                    });
                }
                continue;
            }

            const columns = effectiveCells.map(c => c.text);
            const rowImages = effectiveCells.flatMap(c => c.images || []);
            const rowChildIssues = effectiveCells.flatMap(c => c.lineIssues || []);
            const rowIssueStart = issues.length;
            const text = columns.join('    ').trim();
            let eachCellIsOption = false;
            if (columns.length > 1) {
                eachCellIsOption = columns.every(value =>
                    /^[A-D]\s*[.):：]/i.test(value.replace(/\[\[\/?(?:U|B)\]\]/g,'').trim()));
                if (!eachCellIsOption)
                    issues.push({kind:'table',reason:'Bảng Word nhiều cột có ô không phải phương án A-D; cần xác minh cấu trúc trước khi lưu.'});
            }
            if (columns.length > 1 && eachCellIsOption && rowImages.length > 0) {
                if (effectiveCells.some(c => c.images.length > 1))
                    issues.push({kind:'image',reason:'Ô bảng Word có nhiều ảnh cần kiểm tra vị trí.'});
                const addedRowIssues = issues.slice(rowIssueStart);
                effectiveCells.forEach((c, idx) => {
                    if (c.text || c.images.length)
                        lines.push({text:c.text,image:c.images[0]||'',images:c.images,lineIssues:[...(c.lineIssues||[]),...(idx===0?addedRowIssues:[])]});
                });
            } else if (columns.length > 1 && eachCellIsOption && effectiveCells.some(c => c.lines.length > 1)) {
                const addedRowIssues = issues.slice(rowIssueStart);
                effectiveCells.forEach((c, idx) => {
                    c.lines.forEach((l, lIdx) => {
                        lines.push({
                            ...l,
                            lineIssues: [...(l.lineIssues || []), ...(idx === 0 && lIdx === 0 ? addedRowIssues : [])]
                        });
                    });
                });
            } else {
                if (rowImages.length > 1) issues.push({kind:'image',reason:'Hàng bảng Word có nhiều ảnh cần kiểm tra vị trí.'});
                const addedRowIssues = issues.slice(rowIssueStart);
                if (text || rowImages.length) lines.push({text,image:rowImages[0]||'',images:rowImages,lineIssues:[...rowChildIssues,...addedRowIssues]});
            }
        }
    }
    async function parseBlock(block) {
        const kind=nameOf(block);
        if(kind==='p')await parseParagraph(block);
        else if(kind==='tbl')await parseTable(block);
        else if(kind==='sdt') {
            const content=child(block,'sdtContent');
            if(!content)issues.push({kind:'structure',reason:'Content control Word thiếu phần nội dung.'});
            else for(const item of elements(content))await parseBlock(item);
        } else if(kind==='customXml') {
            for(const item of elements(block))if(nameOf(item)!=='customXmlPr')await parseBlock(item);
        } else if(!['sectPr','bookmarkStart','bookmarkEnd','proofErr','permStart','permEnd'].includes(kind)) {
            issues.push({kind:'structure',reason:'Khối nội dung Word chưa hỗ trợ: '+kind+'. Không cho phép lưu tài liệu bị bỏ sót nội dung.'});
        }
    }
    for(const block of elements(body))await parseBlock(block);
    for(const item of names.filter(x=>/^word\/(?:header|footer)\d+\.xml$/.test(x))) {
        const src=await zip.file(item).async('string');
        if(/<m:oMath\b|Câu\s*\d+:/i.test(src))issues.push({kind:'document',reason:'Tài liệu có nội dung quan trọng trong header/footer: '+item});
    }
    return { lines, formulas, issues, imageCount, paragraphCount, sourceSize:inputLength, engineVersion:WORD_IMPORT_ENGINE_VERSION };
}

