(function (global) {
    'use strict';

    function escapeHtmlText(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function removeDocCitations(text) {
        if (!text) return '';
        return text
            .replace(/\s*\[[^\]]*?\bDoc\b[^\]]*?\]/gi, '')
            .replace(/\s+([.,;:?!])/g, '$1')
            .replace(/ {2,}/g, ' ');
    }

    function extractRawLatexSection5(rawText) {
        if (!rawText) return '';
        const startRe = /(?<!#)###(?!#)\s*(?:mục|câu|phần)?\s*5(?:\b|\.)/i;
        const startIdx = rawText.search(startRe);
        if (startIdx === -1) return '';
        let sub = rawText.substring(startIdx);
        const headerMatch = sub.match(/^(?<!#)###(?!#)\s*(?:mục|câu|phần)?\s*5[^\n]*/i);
        if (headerMatch) {
            const afterHeader = sub.substring(headerMatch[0].length);
            const firstLineEnd = afterHeader.indexOf('\n');
            const sameLineRest = firstLineEnd === -1 ? afterHeader.trim() : afterHeader.substring(0, firstLineEnd).trim();
            if (/^(?:```|\\documentclass\b|\\begin\{|\\usepackage\b|\\usetikzlibrary\b)/.test(sameLineRest)) {
                sub = afterHeader.trimStart();
            } else if (firstLineEnd !== -1) {
                sub = afterHeader.substring(firstLineEnd + 1);
            } else {
                return '';
            }
        }
        const nextSecIdx = sub.search(/(?<!#)###(?!#)\s*(?:mục|câu|phần)?\s*[6-9]\b/i);
        if (nextSecIdx !== -1) sub = sub.substring(0, nextSecIdx);

        const codeBlocks = [];
        const blockRe = /```(?:latex|tex|tikz)?\s*\n?([\s\S]*?)```/gi;
        let bm;
        while ((bm = blockRe.exec(sub)) !== null) {
            const code = bm[1].replace(/\r/g, '').trim();
            if (code) codeBlocks.push(code);
        }
        if (codeBlocks.length > 0) return codeBlocks.join('\n\n');

        let raw = sub.replace(/\r/g, '');
        const hrIdx = raw.search(/\n\s*---+\s*(?:\n|$)/);
        if (hrIdx !== -1) raw = raw.substring(0, hrIdx);
        const endDocMatch = raw.match(/[\s\S]*?\\end\{document\}/);
        if (endDocMatch) raw = endDocMatch[0];
        else {
            const endTikzMatches = [...raw.matchAll(/\\end\{tikzpicture\}/g)];
            if (endTikzMatches.length > 0) {
                const lastMatch = endTikzMatches[endTikzMatches.length - 1];
                raw = raw.substring(0, lastMatch.index + lastMatch[0].length);
            }
        }
        return raw.trim();
    }

    function isNoImageTikz(code) {
        if (!code || typeof code !== 'string') return false;
        const normalized = code
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[đĐ]/g, 'd');
        return /khong\s+co\s+hinh/i.test(normalized);
    }

    function extractSection4Metadata(rawText) {
        if (!rawText) return [];
        const sec4Re = /(?<!#)###(?!#)\s*(?:mục|câu|phần)?\s*4(?:\b|\.)/i;
        const sIdx = rawText.search(sec4Re);
        let sub = '';
        if (sIdx !== -1) {
            sub = rawText.substring(sIdx);
            const nl = sub.indexOf('\n');
            sub = nl !== -1 ? sub.substring(nl + 1) : '';
            const nextSec = sub.search(/(?<!#)###(?!#)\s*(?:mục|câu|phần)?\s*[5-9]\b/i);
            if (nextSec !== -1) sub = sub.substring(0, nextSec);
        } else {
            const afterSec3 = rawText.search(/(?<!#)###(?!#)\s*(?:mục|câu|phần)?\s*3(?:\b|\.)/i);
            let tail = afterSec3 !== -1 ? rawText.substring(afterSec3) : rawText;
            tail = tail.replace(/```[\s\S]*?```/g, '\n');
            const sec5 = tail.search(/(?<!#)###(?!#)\s*(?:mục|câu|phần)?\s*5(?:\b|\.)/i);
            if (sec5 !== -1) tail = tail.substring(0, sec5);
            sub = tail;
        }

        const fence = sub.match(/```(?:markdown|md|text)?\s*\n?([\s\S]*?)\n?```/i);
        if (fence) sub = fence[1];

        const items = [];
        const seen = new Set();
        for (const rawLine of sub.replace(/\r/g, '').split('\n')) {
            const ln = rawLine.trim();
            if (!ln || /^---+$/.test(ln)) continue;
            let m = ln.match(/^(?:[-*+•]|\d+[.)])?\s*\*\*([^*\n]+?)\*\*\s*:?\s*(.+)$/);
            if (!m) m = ln.match(/^(?:[-*+•]|\d+[.)])\s*([^:\n]{2,60}?)\s*:\s*(.+)$/);
            if (!m && sIdx !== -1) m = ln.match(/^([^:\n]{2,55}?)\s*:\s*(.+)$/);
            if (!m) continue;

            const cleanKey = m[1].replace(/[:*`]/g, '').replace(/\s+/g, ' ').trim();
            const cleanVal = fixVietnameseOrthographyIY(m[2].replace(/^[\s:_`*]+|[\s`*]+$/g, '').trim());
            if (!cleanKey || !cleanVal) continue;
            const dedupeKey = cleanKey.toLowerCase();
            if (seen.has(dedupeKey)) continue;
            seen.add(dedupeKey);
            items.push({ key: cleanKey, value: cleanVal });
        }
        return items;
    }

    function splitTextIntoSentences(text) {
        if (!text || !text.trim()) return [];
        const mathBlocks = [];
        let safeText = text.replace(/(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\$[^\$\n]+?\$|\\\(.*?\\\))/g, (m) => {
            mathBlocks.push(m);
            return `___MATH_BLOCK_${mathBlocks.length - 1}___`;
        });
        const numProtect = [];
        safeText = safeText.replace(/(?<=\d)[.:](?=\d)/g, (m) => {
            numProtect.push(m);
            return `___NUM_PROTECT_${numProtect.length - 1}___`;
        });
        const abbr = [];
        safeText = safeText.replace(/(?:\bv\.v\.?|\bt\.g\.?|(?:\b(?:TP|TS|ThS|BS|STT|Stt|NXB|tr|ha|kg|g|cm|mm|m|km))\.)/gi, (m) => {
            abbr.push(m);
            return `___ABBR_${abbr.length - 1}___`;
        });
        const rawSentences = safeText.split(/(?<=[.?!:;]["'”’\)\]]*)\s+(?=[A-Za-z0-9\u00C0-\u024F\u1EA0-\u1EFF\\\$]|___MATH_BLOCK_|___ABBR_)/gu);
        return rawSentences
            .map((s) => s
                .replace(/___ABBR_(\d+)___/g, (_, idx) => abbr[parseInt(idx, 10)])
                .replace(/___NUM_PROTECT_(\d+)___/g, (_, idx) => numProtect[parseInt(idx, 10)])
                .replace(/___MATH_BLOCK_(\d+)___/g, (_, idx) => mathBlocks[parseInt(idx, 10)])
                .trim())
            .filter(Boolean);
    }

    function formatSolutionSentencesLineByLine(text, typeCode) {
        if (!text || !text.trim()) return text;
        const rawLines = text.split('\n');
        const out = [];
        const headerRegex = /^(?:[#*_\s]*)(Khẳng định\s*(?:\$[1-4A-Za-z]\$|\([1-4A-Za-z]\)|[1-4A-Za-z\d])|Phát biểu\s*(?:\$[1-4A-Za-z]\$|\([1-4A-Za-z]\)|[1-4A-Za-z\d])|Mệnh đề\s*(?:\$[1-4A-Za-z]\$|\([1-4A-Za-z]\)|[1-4A-Za-z\d])|[a-dA-D][\.\)])[\:\.\s]+(đúng|sai)[\.\:\s]*/i;
        let i = 0;
        while (i < rawLines.length) {
            const line = rawLines[i].trim();
            if (!line) { i++; continue; }
            if (typeCode === 'DUNG_SAI') {
                const hm = line.match(headerRegex);
                if (hm) {
                    let headerStr = hm[0].trim();
                    if (!/[.?!:]$/.test(headerStr)) headerStr += '.';
                    let rest = line.substring(hm[0].length).trim();
                    if (!rest && i + 1 < rawLines.length) {
                        let j = i + 1;
                        while (j < rawLines.length && !rawLines[j].trim()) j++;
                        if (j < rawLines.length) {
                            const ns = splitTextIntoSentences(rawLines[j].trim());
                            if (ns.length > 0) {
                                rest = ns[0];
                                rawLines[j] = ns.slice(1).join(' ');
                            }
                        }
                    }
                    if (rest) {
                        const sents = splitTextIntoSentences(rest);
                        if (sents.length > 0) {
                            out.push(`${headerStr} ${sents[0]}`);
                            for (let k = 1; k < sents.length; k++) out.push(sents[k]);
                        } else out.push(headerStr);
                    } else out.push(headerStr);
                    i++;
                    continue;
                }
            }
            for (const s of splitTextIntoSentences(line)) out.push(s);
            i++;
        }
        return out.filter((l) => l.trim() !== '').join('\n');
    }

    function fixVietnameseOrthographyIY(text) {
        if (!text) return '';
        const yToIMap = {
            'ỳ': 'ì', 'ý': 'í', 'ỷ': 'ỉ', 'ỹ': 'ĩ', 'ỵ': 'ị',
            'Ỳ': 'Ì', 'Ý': 'Í', 'Ỷ': 'Ỉ', 'Ỹ': 'Ĩ', 'Ỵ': 'Ị'
        };
        const parts = String(text).split(/(```[\s\S]*?```|`[^`\n]+`|\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\$[^\$\n]+?\$|\\\([\s\S]*?\\\))/g);
        const consToneRe = /(?<![\p{L}\d\\])([klmstvKLMSTV])([ỳýỷỹỵỲÝỶỸỴ])(?![\p{L}\d])/gu;
        const properPrefixRe = /(?:^|[\s(\[{"'“‘])(?:nước|người|tiếng|châu|bắc|nam|trung|đô\s*la|hoa|nhà|triều|họ|anh|chị|cô|thầy|bác|chú|cậu|dì|bạn|em|ông|bà|cụ)\s+$/iu;
        const properPlaceMyRe = /^\s*(?:Tho|Đình|Sơn|Đức|Hào|Lộc|Xuyên|Latinh|La[-\s]?tinh)\b/iu;
        const commonLowerAfterMyRe = /^\s*(?:thuật|mãn|phẩm|quan|lệ|miều)\b/iu;
        const upperNextWordRe = /^\s+\p{Lu}\p{Ll}*/u;
        const kyProperNextRe = /^\s*(?:Co|Anh|Sơn|Hòa|Hoà)\b/u;

        for (let i = 0; i < parts.length; i += 2) {
            let seg = parts[i].replace(consToneRe, (match, c, yChar, offset, fullStr) => {
                const lowerC = c.toLowerCase();
                const lowerY = yChar.toLowerCase();
                const isFirstUpper = c !== lowerC;
                const isSecondLower = yChar === lowerY;
                const isTitleCase = isFirstUpper && isSecondLower;
                const isAllCaps = isFirstUpper && !isSecondLower;
                const before = fullStr.slice(Math.max(0, offset - 28), offset);
                const after = fullStr.slice(offset + match.length, offset + match.length + 28);

                if (properPrefixRe.test(before) && (isTitleCase || isAllCaps)) return match;
                if (lowerC === 'm' && lowerY === 'ỹ' && (isTitleCase || isAllCaps)) {
                    if (properPlaceMyRe.test(after)) return match;
                    if (isTitleCase && !commonLowerAfterMyRe.test(after)) return match;
                }
                if (isTitleCase) {
                    if (lowerC === 'k' && kyProperNextRe.test(after)) return match;
                    if (upperNextWordRe.test(after)) return match;
                }
                return c + (yToIMap[yChar] || yChar);
            });
            seg = seg.replace(/(?<![\p{L}\d\\])(h)(y)(?=\s+(?:vọng|sinh|hữu)(?![\p{L}\d]))/giu, (_, h) => h + 'i');
            parts[i] = seg;
        }
        return parts.join('');
    }

    function fixVietnameseTonePlacement(text) {
        if (!text) return '';
        const map = {
            òa: 'oà', óa: 'oá', ỏa: 'oả', õa: 'oã', ọa: 'oạ', Òa: 'Oà', Óa: 'Oá', Ỏa: 'Oả', Õa: 'Oã', Ọa: 'Oạ',
            òe: 'oè', óe: 'oé', ỏe: 'oẻ', õe: 'oẽ', ọe: 'oẹ', Òe: 'Oè', Óe: 'Oé', Ỏe: 'Oẻ', Õe: 'Oẽ', Ọe: 'Oẹ',
            ùy: 'uỳ', úy: 'uý', ủy: 'uỷ', ũy: 'uỹ', ụy: 'uỵ', Ùy: 'Uỳ', Úy: 'Uý', Ủy: 'Uỷ', Ũy: 'Uỹ', Ụy: 'Uỵ'
        };
        const toned = text.normalize('NFC').replace(new RegExp(Object.keys(map).join('|'), 'g'), (m) => map[m] || m);
        return fixVietnameseOrthographyIY(toned);
    }

    function formatLargeNumbers(text) {
        if (!text) return '';
        const normalized = text.replace(/(\d+)\\\s+(?=\d)/g, '$1');
        return normalized.replace(/(?<![&#A-Za-z0-9])\b(\d+)(?:([.,]|\{,\})(\d+))?(?![A-Za-z0-9])/g, (m, intPart, sep, decPart) => {
            const fmtInt = intPart.length >= 5 ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '\\ ') : intPart;
            return sep && decPart ? fmtInt + sep + decPart : fmtInt;
        });
    }

    function formatRomanNumerals(text) {
        if (!text) return '';
        const multiRoman = '(?:XVIII|VIII|XVII|XXII|XIII|XIV|XVI|XIX|III|VII|XII|XXI|II|IV|VI|IX|XI|XV|XX)';
        const singleRoman = '(?:I|V|X)';
        const allRoman = `(?:${multiRoman}|${singleRoman})`;

        const romanPrefixRe = /(?:^|[\s(\[{"'“‘,;:])(?:chương|phần|mục|thế\s+k[ỉỷ]|qu[ýí]|góc\s+phần\s+tư(?:\s+thứ)?|phần\s+tư(?:\s+thứ)?|học\s+k[ìỳ]|k[ìỳ]|đợt|giai\s+đoạn|loại|hạng|cấp|bậc|tổ|đội|nhóm|khu(?:\s+vực)?|xưởng|phân\s+xưởng|nhà\s+máy|dây\s+chuyền|bể|vòi|thùng|lô|kho|máy|xe|tàu|ca|vụ|vòng|hiệp|bảng|nhánh|lần(?:\s+thứ)?|cách|trường\s+hợp|dạng|tầng|phòng|chữ\s+số\s+la\s+mã|số\s+la\s+mã|kí\s+hiệu\s+la\s+mã)\s+$/iu;
        const nonRomanPrefixRe = /(?:^|[\s(\[{"'“‘,;:])(?:điểm|trung\s+điểm|giao\s+điểm|tâm|đỉnh|chân|hình\s+chiếu|đường\s+thẳng|đoạn\s+thẳng|đoạn\s+thằng|tia|cạnh|góc|tam\s+giác|tứ\s+giác|đường\s+tròn|mặt\s+cầu|mặt\s+phẳng|vectơ|véc\s*tơ|tại|qua|đi\s+qua|cắt|gọi|lấy|thể\s+tích|vận\s+tốc|cường\s+độ|điện\s+áp|hiệu\s+điện\s+thế|biến\s+cố|tập\s+hợp|siêu\s+thị|cửa\s+hàng|hãng|công\s+ty|nhãn\s+hàng|thương\s+hiệu|chất|dung\s+dịch|kim\s+loại)\s+$/iu;
        const afterRomanListRe = /\$\\text\{(?:XVIII|VIII|XVII|XXII|XIII|XIV|XVI|XIX|III|VII|XII|XXI|II|IV|VI|IX|XI|XV|XX|I|V|X)\}\$\s*(?:,|;|và|hay|hoặc|–|-|đến|tới)\s*$/iu;
        const beforeMultiRomanListRe = new RegExp(`^\\s*(?:,|;|và|hay|hoặc|–|-|đến|tới)\\s*(?:\\$\\\\text\\{|\\$|\\\\\\()?${multiRoman}(?:\\}\\$|\\$|\\\\\\))?(?![\\p{L}\\d])`, 'u');

        const isSingleLetterRomanContext = (before, after) => {
            if (nonRomanPrefixRe.test(before)) return false;
            if (/^\s*[\(\[\{=<>+\-*/^_]/.test(after)) return false;
            if (romanPrefixRe.test(before)) return true;
            if (afterRomanListRe.test(before)) return true;
            if (beforeMultiRomanListRe.test(after)) return true;
            return false;
        };

        const isMultiLetterRomanContext = (before, after) => {
            if (nonRomanPrefixRe.test(before)) return false;
            if (/^\s*[\(\[=<>^_]/.test(after)) return false;
            return true;
        };

        // Bước 1: Chỉ đổi $I$/$V$/$X$ sang $\text{...}$ khi có ngữ cảnh số La Mã rõ ràng; bảo vệ điểm hình học $I$, tâm $I$, thể tích $V$, nhãn $X$
        const mathRomanRe = new RegExp(`(\\$|\\\\\\()(${allRoman})(\\$|\\\\\\))`, 'g');
        let step1Out = '';
        let step1Last = 0;
        let m1;
        while ((m1 = mathRomanRe.exec(text)) !== null) {
            const [match, openDelim, roman, closeDelim] = m1;
            step1Out += text.slice(step1Last, m1.index);
            const validPair = (openDelim === '$' && closeDelim === '$') || (openDelim === '\\(' && closeDelim === '\\)');
            const before = step1Out;
            const after = text.slice(m1.index + match.length);
            const shouldConvert = validPair && (roman.length === 1
                ? isSingleLetterRomanContext(before, after)
                : isMultiLetterRomanContext(before, after));
            step1Out += shouldConvert ? `$\\text{${roman}}$` : match;
            step1Last = m1.index + match.length;
        }
        step1Out += text.slice(step1Last);

        // Bước 2: Xử lí số La Mã trần nằm ngoài khối toán $...$
        const parts = step1Out.split(/(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\$[^\$\n]+?\$|\\\(.*?\\\))/g);
        const bareRomanRe = new RegExp(`(?<![\\\\\\p{L}\\d])(${allRoman})(?![\\p{L}\\d])`, 'gu');
        for (let i = 0; i < parts.length; i += 2) {
            const seg = parts[i];
            const prevTail = i > 0 ? parts[i - 1] : '';
            const nextHead = i + 1 < parts.length ? parts[i + 1] : '';
            let out = '';
            let lastIdx = 0;
            let m2;
            bareRomanRe.lastIndex = 0;
            while ((m2 = bareRomanRe.exec(seg)) !== null) {
                const match = m2[0];
                const roman = m2[1];
                out += seg.slice(lastIdx, m2.index);
                const before = prevTail + out;
                const after = seg.slice(m2.index + match.length) + nextHead;
                const shouldConvert = roman.length === 1
                    ? isSingleLetterRomanContext(before, after)
                    : isMultiLetterRomanContext(before, after);
                out += shouldConvert ? `$\\text{${roman}}$` : match;
                lastIdx = m2.index + match.length;
            }
            out += seg.slice(lastIdx);
            parts[i] = out;
        }
        return parts.join('');
    }

    function formatSingleUppercaseLetters(text) {
        if (!text) return '';
        const parts = text.split(/(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\$[^\$\n]+?\$|\\\(.*?\\\))/g);
        const singleRe = /(?<![\\a-zA-Z\d\u00C0-\u024F\u1EA0-\u1EFF])([A-Z])(?![a-zA-Z\d\u00C0-\u024F\u1EA0-\u1EFF])/g;
        for (let i = 0; i < parts.length; i += 2) {
            parts[i] = parts[i].replace(singleRe, (match, letter, offset, fullStr) => {
                const before = fullStr.substring(0, offset);
                const after = fullStr.substring(offset + match.length);
                if ((offset === 0 || /\n\s*$/.test(before)) && /^[\.\)]/.test(after)) return match;
                if (['Ý', 'Ở', 'Ổ', 'Ơ', 'Ờ', 'Ợ', 'Ư', 'Ừ', 'Ứ', 'Ử', 'Ữ', 'Ự'].includes(letter)) return match;
                return `$${letter}$`;
            });
        }
        return parts.join('');
    }

    function formatPrimeQuotes(text) {
        if (!text) return '';
        return text
            .replace(/''|’’|′′/g, '^\\prime ^\\prime ')
            .replace(/'|’|′/g, '^\\prime ')
            .replace(/\\prime(?=[a-zA-Z])/g, '\\prime ')
            .replace(/\\prime\s+/g, '\\prime ')
            .replace(/\\prime\s+([,\.;\)\}\]\$])/g, '\\prime$1');
    }

    function convertDfracInScripts(text) {
        if (!text || !text.includes('\\dfrac')) return text || '';

        const findMatchingBrace = (str, openIdx) => {
            let depth = 0;
            for (let i = openIdx; i < str.length; i++) {
                if (str[i] === '\\') { i++; continue; }
                if (str[i] === '{') depth++;
                else if (str[i] === '}') {
                    depth--;
                    if (depth === 0) return i;
                }
            }
            return -1;
        };

        const readScriptArg = (str, idx) => {
            let j = idx;
            while (j < str.length && (str[j] === ' ' || str[j] === '\t')) j++;
            if (j >= str.length) return null;
            if (str[j] === '{') {
                const closeIdx = findMatchingBrace(str, j);
                if (closeIdx === -1) return null;
                return { start: j, end: closeIdx + 1, isGroup: true };
            }
            if (str.slice(j).startsWith('\\dfrac') && !/[a-zA-Z]/.test(str[j + 6] || '')) {
                return { start: j, end: j + 6, isGroup: false, isBareDfrac: true };
            }
            if (str[j] === '\\') {
                let k = j + 1;
                if (k < str.length && /[a-zA-Z]/.test(str[k])) {
                    while (k < str.length && /[a-zA-Z]/.test(str[k])) k++;
                } else if (k < str.length) {
                    k++;
                }
                return { start: j, end: k, isGroup: false };
            }
            return { start: j, end: j + 1, isGroup: false };
        };

        // Pass 1: Subscripts on integrals, logarithms, and evaluation bars/brackets (cận tích phân, cơ số log, thế cận)
        const subAnchorRe = /(?:\\(?:i{1,3}nt|oint)(?![a-zA-Z])(?:\s*\\(?:no)?limits(?![a-zA-Z]))*|\\log(?![a-zA-Z])|(?:\\(?:[Bb]igg?[lr]?|right)\s*)?(?:(?<!\\)\||\\r?vert(?![a-zA-Z])|(?<!\\)\]))/g;
        let pass1 = '';
        let lastPos = 0;
        let m;
        while ((m = subAnchorRe.exec(text)) !== null) {
            let p = m.index + m[0].length;
            while (p < text.length && (text[p] === ' ' || text[p] === '\t')) p++;
            if (p < text.length && text[p] === '^') {
                const supArg = readScriptArg(text, p + 1);
                if (supArg) {
                    p = supArg.end;
                    while (p < text.length && (text[p] === ' ' || text[p] === '\t')) p++;
                }
            }
            if (p < text.length && text[p] === '_') {
                const subArg = readScriptArg(text, p + 1);
                if (subArg && (subArg.isGroup || subArg.isBareDfrac)) {
                    pass1 += text.slice(lastPos, subArg.start);
                    pass1 += text.slice(subArg.start, subArg.end).replace(/\\dfrac(?![a-zA-Z])/g, '\\frac');
                    lastPos = subArg.end;
                    subAnchorRe.lastIndex = subArg.end;
                }
            }
        }
        pass1 += text.slice(lastPos);

        // Pass 2: All superscripts (số mũ + cận trên tích phân / thế cận)
        let out = '';
        let i = 0;
        while (i < pass1.length) {
            if (pass1[i] === '\\') {
                out += pass1.slice(i, i + 2);
                i += 2;
                continue;
            }
            if (pass1[i] === '^') {
                const supArg = readScriptArg(pass1, i + 1);
                if (supArg && (supArg.isGroup || supArg.isBareDfrac)) {
                    out += pass1.slice(i, supArg.start);
                    out += pass1.slice(supArg.start, supArg.end).replace(/\\dfrac(?![a-zA-Z])/g, '\\frac');
                    i = supArg.end;
                    continue;
                }
            }
            out += pass1[i];
            i++;
        }
        return out;
    }

    function formatLatexSymbols(text) {
        if (!text) return '';
        return convertDfracInScripts(text
            .replace(/\\triangle(?![a-zA-Z])/g, '\\Delta')
            .replace(/\\implies\b/g, '\\Rightarrow')
            .replace(/\\iff\b/g, '\\Leftrightarrow')
            .replace(/\\vec(?![a-zA-Z])/g, '\\overrightarrow')
            .replace(/\{,\}/g, ',')
            .replace(/\\bigg\\vert\{\}/g, '\\bigg|'));
    }

    function formatLatexBrackets(text) {
        if (!text) return '';
        return text
            .replace(/([\(\[])\s*(?<!\$)\$(?!\$)([^\$\n]+?)(?<!\$)\$(?!\$)\s*([\)\]])/g, (_, o, c, cl) => `$${o}${c.trim()}${cl}$`)
            .replace(/\{\s*(?<!\$)\$(?!\$)([^\$\n]+?)(?<!\$)\$(?!\$)\s*\}/g, (_, c) => `$\\{${c.trim()}\\}$`);
    }

    function cleanLatexTextIt(text) {
        if (!text) return '';
        let res = text;
        let prev;
        do { prev = res; res = res.replace(/\\textit\{([^{}]*)\}/gi, '$1'); } while (res !== prev);
        return res;
    }

    function cleanVietnameseInLatex(text) {
        if (!text) return '';
        const vnAccentRegex = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđÀÁẢÃẠĂẰẮẲẴẶÂẦẤẨẪẬÈÉẺẼẸÊỀẾỂỄỆÌÍỈĨỊÒÓỎÕỌÔỒỐỔỖỘƠỜỚỞỠỢÙÚỦŨỤƯỪỨỬỮỰỲÝỶỸỴĐ]/;
        const vnUnitWordsRegex = /\b(?:đồng|nghìn|triệu|tỉ|tỷ|người|học sinh|cây|viên|bút|lít|gam|tạ|tấn|giờ|phút|giây|chiếc|quyển|cuốn|bông|quả|con|mét|nam|nữ)\b/i;
        const hasVn = (s) => !!s && (vnAccentRegex.test(s) || vnUnitWordsRegex.test(s));

        text = text.replace(/_(?:\{\\text\{[^{}]*\}?\}?|\\text\{[^{}]*\}?|\{[^{}]*\})/g, (m) =>
            m.replace(new RegExp(vnAccentRegex.source, 'g'), '')
        );

        const expUnits = ['m', 'cm', 'dm', 'mm', 'km'];
        const parts = text.split('$');
        for (let i = 1; i < parts.length; i += 2) {
            const inner = parts[i].trim();
            if (!hasVn(inner)) continue;

            const m1 = inner.match(/^(.*?)\s*(?:\\text\{\s*)?(\(?)\s*(?:\\text\{\s*)?([^/(){}]+?)\s*\}?\s*\/\s*(?:\\text\{\s*)?([a-zA-Z]+)\s*\}?\s*\^\s*(\{?[23]\}?)(?:\\text\{\s*([.)\]]*)\s*\}|\s*([.)\]]*))?\s*$/);
            if (m1 && hasVn(m1[3])) {
                let vnPart = m1[3].trim();
                const unit = m1[4].toLowerCase();
                const exp = m1[5].replace(/[{}]/g, '');
                const closeTrail = m1[6] || m1[7] || '';
                let punct = '';
                if (/[.,;:!]/.test(closeTrail)) punct = closeTrail.replace(/[^.,;:!]/g, '');
                else if (/[.,;:!]$/.test(vnPart)) { punct = vnPart.slice(-1); vnPart = vnPart.slice(0, -1).trim(); }
                const hasP = Boolean(m1[2] || closeTrail.includes(')') || (inner.endsWith(')') && inner.includes('(')));
                const unitLatex = expUnits.includes(unit) ? `\\text{${unit}}^${exp}` : `${unit}^${exp}`;
                parts[i] = `__PROCESSED__${m1[1].trim() ? '$' + m1[1].trim() + '$ ' : ''}${hasP ? '(' : ''}${vnPart}/$${unitLatex}$${hasP ? ')' : ''}${punct}`;
                continue;
            }

            const m2 = inner.match(/^(.*?)\s*(?:\\text\{\s*)?(\(?)\s*(?:\\text\{\s*)?([a-zA-Z]+)\s*\}?\s*\^\s*(\{?[23]\}?)\s*(?:\\text\{\s*)?\/\s*(?:\\text\{\s*)?([^/(){}]+?)\s*(?:\}\s*)?([.)\]]*)\s*\}?\s*$/);
            if (m2 && hasVn(m2[5])) {
                const unit = m2[3].toLowerCase();
                const exp = m2[4].replace(/[{}]/g, '');
                let vnPart = m2[5].replace(/[})]/g, '').trim();
                const closeTrail = m2[6] || '';
                let punct = '';
                if (/[.,;:!]/.test(closeTrail)) punct = closeTrail.replace(/[^.,;:!]/g, '');
                else if (/[.,;:!]$/.test(vnPart)) { punct = vnPart.slice(-1); vnPart = vnPart.slice(0, -1).trim(); }
                const hasP = Boolean(m2[2] || closeTrail.includes(')') || (inner.endsWith(')') && inner.includes('(')));
                const unitLatex = expUnits.includes(unit) ? `\\text{${unit}}^${exp}` : `${unit}^${exp}`;
                parts[i] = `__PROCESSED__${m2[1].trim() ? '$' + m2[1].trim() + '$ ' : ''}${hasP ? '(' : ''}$${unitLatex}$/${vnPart}${hasP ? ')' : ''}${punct}`;
                continue;
            }

            const m3 = inner.match(/^(.*?)\s*\\text\{\s*(\(?)\s*([^}]+?)\s*(\)?)\s*\}?\s*(\)?)\s*$/) ||
                inner.match(/^(.*?)\s*(\()\s*([^()\$]+?)\s*(\))\s*$/);
            if (m3 && hasVn(m3[3])) {
                let openP = m3[2];
                let closeP = m3[4] || m3[5] || '';
                let cleanedVn = m3[3].trim();
                let punct = '';
                if (/[.,;:!]/.test(cleanedVn)) { punct = cleanedVn.slice(-1); cleanedVn = cleanedVn.slice(0, -1).trim(); }
                if (cleanedVn.endsWith(')')) { closeP = ')'; cleanedVn = cleanedVn.slice(0, -1).trim(); }
                if (cleanedVn.startsWith('(')) { openP = '('; cleanedVn = cleanedVn.slice(1).trim(); }
                const hasP = Boolean(openP || closeP);
                parts[i] = `__PROCESSED__${m3[1].trim() ? '$' + m3[1].trim() + '$ ' : ''}${hasP ? '(' : ''}${cleanedVn}${hasP ? ')' : ''}${punct}`;
            }
        }

        let res = '';
        for (let i = 0; i < parts.length; i++) {
            if (i % 2 === 1) res += parts[i].startsWith('__PROCESSED__') ? parts[i].substring(13) : `$${parts[i]}$`;
            else res += parts[i];
        }
        return res;
    }

    function formatUnitsOfMeasurement(text) {
        if (!text) return '';
        const expUnits = ['m', 'cm', 'dm', 'mm', 'km'];
        const wrapUnit = (m, u, exp) => {
            const unit = u.toLowerCase();
            const e = exp.replace(/[{}]/g, '');
            return expUnits.includes(unit) ? `\\left(\\text{${unit}}^${e}\\right)` : m;
        };
        text = text.replace(/\\text\{\s*\(\s*([a-zA-Z]+)\s*\}\s*\^\s*(\{?[23]\}?)\s*(?:\\text\{\s*\)\s*\}|\s*\))/g, wrapUnit);
        text = text.replace(/\\text\{\s*\(\s*([a-zA-Z]+)\s*\^\s*(\{?[23]\}?)\s*\)\s*\}/g, wrapUnit);
        text = text.replace(/(?:\\left\(|\()\s*(?:\\text\{\s*([a-zA-Z]+)\s*\}|([a-zA-Z]+))\s*\^\s*(\{?[23]\}?)\s*(?:\\right\)|\))/g, (m, u1, u2, exp) => wrapUnit(m, u1 || u2, exp));
        text = text.replace(/(?:\\left\(|\()\s*\\text\{\s*([a-zA-Z]+)\s*\^\s*(\{?[23]\}?)\s*\}\s*(?:\\right\)|\))/g, wrapUnit);
        return text;
    }

    function capitalizeFirstLetter(str) {
        if (!str) return str;
        const t = str.trim();
        return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
    }

    function fixIncompleteQuestion(debai) {
        if (!debai) return debai;
        const pattern = /(?:(?:Trong\s+(?:các|số\s+các)\s+)?(?:(khẳng định|phát biểu|mệnh đề)\s+)?(?:sau(?: đây)?,?\s+)?)?(khẳng định|phát biểu|mệnh đề)\s+(đúng|sai)(?:\s+là)?[\:\.\s]*$/i;
        return debai.replace(pattern, (_, _p1, noun, corr) => `Trong các ${noun.toLowerCase()} sau, ${noun.toLowerCase()} nào ${corr.toLowerCase()}?`).trim();
    }

    function parseGeminiOutputPure(inputRaw) {
        const rawText = removeDocCitations(String(inputRaw || ''));
        if (!rawText.trim()) return null;

        let targetText = rawText;
        const sec1Idx = rawText.search(/(?<!#)###(?!#)\s*(?:mục|câu)?\s*1\b/i);
        const sec2Idx = rawText.search(/(?<!#)###(?!#)\s*(?:mục|câu)?\s*2\b/i);
        if (sec1Idx !== -1) targetText = (sec2Idx !== -1 && sec2Idx > sec1Idx) ? rawText.substring(sec1Idx, sec2Idx) : rawText.substring(sec1Idx);
        else if (sec2Idx !== -1) targetText = rawText.substring(0, sec2Idx);

        const pickLastAns = (src) => {
            const re = /(?:_|\*\*|\*)?Đáp án:(?:_|\*\*|\*)?\s*(.*?)(?:\n|$)/gi;
            const list = [];
            let m;
            while ((m = re.exec(src)) !== null) {
                let val = m[1].replace(/^[_\*]+|[_\*]+$/g, '').trim();
                if (val.endsWith('.')) val = val.slice(0, -1).trim();
                if (val) list.push([m[0], val]);
            }
            return list.length > 0 ? list[list.length - 1] : null;
        };
        const ansMatch = pickLastAns(targetText) || pickLastAns(rawText);

        const extractSec = (startRe, endRe) => {
            const sIdx = rawText.search(startRe);
            if (sIdx === -1) return '';
            let sub = rawText.substring(sIdx);
            const nl = sub.indexOf('\n');
            if (nl !== -1) sub = sub.substring(nl + 1);
            if (endRe) {
                const eIdx = sub.search(endRe);
                if (eIdx !== -1) sub = sub.substring(0, eIdx);
            }
            const cb = sub.match(/```(?:latex)?\s*\n?([\s\S]*?)\n?```/i);
            let content = cb ? cb[1] : sub;
            content = content.replace(/(?:_|\*\*|\*)?Đáp án:(?:_|\*\*|\*)?\s*.*?(?:\n|$)/gi, '');
            content = content.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
            content = fixVietnameseTonePlacement(content);
            content = formatLargeNumbers(content);
            content = formatRomanNumerals(content);
            content = formatSingleUppercaseLetters(content);
            content = formatPrimeQuotes(content);
            content = cleanVietnameseInLatex(content);
            content = formatUnitsOfMeasurement(content);
            content = formatLatexSymbols(content);
            content = formatLatexBrackets(content);
            content = cleanLatexTextIt(content);
            return removeDocCitations(content);
        };

        const questionText = extractSec(/(?<!#)###(?!#)\s*(?:mục|câu)?\s*1\b/i, /(?<!#)###(?!#)\s*(?:mục|câu)?\s*2\b/i);
        const hintText = extractSec(/(?<!#)###(?!#)\s*(?:mục|câu)?\s*2\b/i, /(?<!#)###(?!#)\s*(?:mục|câu)?\s*3\b/i);
        const solText = extractSec(/(?<!#)###(?!#)\s*(?:mục|câu)?\s*3\b/i, /(?<!#)###(?!#)\s*(?:mục|câu)?\s*[45](?:\b|\.)|(?:^|\n)\s*[-*]\s*\*\*(?:Chương|Bài|Độ khó|Động từ|Thẻ thực|ID KCT)/i);
        const metadataList = extractSection4Metadata(inputRaw);
        const tikzLatex = extractRawLatexSection5(inputRaw);

        const findMetaVal = (...patterns) => {
            for (const pat of patterns) {
                const found = metadataList.find((item) => pat.test(item.key));
                if (found) return found.value;
            }
            return '';
        };
        const diffVal = findMetaVal(/độ\s*khó|mức\s*độ/i) || ((rawText.match(/(?:^|\n)\s*[-*]\s*\*\*Độ khó:\*\*\s*(.*)/i) || [])[1] || '').trim();
        const iidVal = findMetaVal(/iid|id\s*kct/i);
        const verbVal = findMetaVal(/động\s*từ|năng\s*lực/i);
        const tagVal = findMetaVal(/thẻ|tag|thực\s*tế|thực\s*tiễn/i);
        const chapterVal = findMetaVal(/^chương\b/i);
        const lessonVal = findMetaVal(/^bài\b/i);
        const kctContentVal = findMetaVal(/nội\s*dung\s*kct|yêu\s*cầu\s*cần\s*đạt/i);
        const competencyVal = findMetaVal(/năng\s*lực/i);
        const metadataMap = {};
        metadataList.forEach((it) => { metadataMap[it.key] = it.value; });

        let options = [];
        let deBai = questionText;
        const isShortAnswer = questionText.includes('____');
        const isTrueFalse = questionText.toLowerCase().includes('xét tính đúng sai');

        if (questionText && !isShortAnswer) {
            const lines = questionText.split('\n').filter((l) => l.trim() !== '');
            if (isTrueFalse) {
                const cmdIdx = lines.findIndex((ln) => /^xét tính đúng\s*[-,\/]?\s*sai(?:\s+(?:của\s+)?(?:các|những|hai|ba|bốn|[2-4])\s+(?:khẳng định|phát biểu|mệnh đề)\s+(?:sau|sau đây))?\s*:?$/i.test(ln.replace(/^[#*_\s]+|[#*_\s]+$/g, '').trim()));
                if (cmdIdx !== -1) {
                    deBai = lines.slice(0, cmdIdx + 1).join('\n').trim();
                    options = lines.slice(cmdIdx + 1).map((l) => l.trim().replace(/^[\-\*\+]\s*/, '').replace(/^[A-D][\.\)]\s*/i, '').replace(/^(?:Khẳng định|Phát biểu|Mệnh đề)\s+[1-4][\.\:]\s*/i, ''));
                } else {
                    const ansTf = ansMatch ? ansMatch[1].toLowerCase().match(/(đúng|sai)/g) : null;
                    const tfSliceLen = (ansTf && ansTf.length >= 2 && ansTf.length <= 4) ? ansTf.length : 4;
                    if (lines.length >= tfSliceLen + 1) {
                        options = lines.slice(-tfSliceLen).map((l) => l.trim().replace(/^[\-\*\+]\s*/, '').replace(/^[A-D][\.\)]\s*/i, '').replace(/^(?:Khẳng định|Phát biểu|Mệnh đề)\s+[1-4][\.\:]\s*/i, ''));
                        deBai = lines.slice(0, -tfSliceLen).join('\n').trim();
                    }
                }
            } else if (lines.length >= 5) {
                options = lines.slice(-4).map((l) => l.trim().replace(/^[\-\*\+]\s*/, '').replace(/^[A-D][\.\)]\s*/i, ''));
                deBai = lines.slice(0, -4).join('\n').trim();
            }
        }

        const isMultipleChoice = options.length === 4 && !isTrueFalse && !isShortAnswer;
        let questionTypeStr = 'Không xác định';
        let typeCode = 'UNKNOWN';
        let typeColor = 'var(--text-secondary)';
        if (isShortAnswer) { questionTypeStr = 'Điền đáp án'; typeCode = 'DIEN_DAPAN'; typeColor = 'var(--warning)'; }
        else if (isTrueFalse) { questionTypeStr = 'Đúng / Sai'; typeCode = 'DUNG_SAI'; typeColor = 'var(--accent)'; }
        else if (isMultipleChoice) { questionTypeStr = 'Trắc nghiệm'; typeCode = 'TRAC_NGHIEM'; typeColor = 'var(--success)'; }

        const formatDeBaiParagraph = (txt, tc) => {
            if (!txt) return '';
            const lines = txt.split('\n').map((l) => l.trim()).filter(Boolean);
            if (lines.length <= 1) {
                let r = txt.trim();
                if (tc === 'DIEN_DAPAN' && r && !/[.?!:]$/.test(r)) r += '.';
                return r;
            }
            if (tc === 'DUNG_SAI') {
                const ctx = []; const cmd = [];
                lines.forEach((ln, idx) => {
                    const cl = ln.replace(/^[#*_\s]+|[#*_\s]+$/g, '').trim();
                    const isCmd = /xét tính đúng\s*[-,\/]?\s*sai|các (khẳng định|phát biểu|mệnh đề) (sau|đây)|đúng hay sai|chọn (đúng|sai)/i.test(cl) ||
                        (idx === lines.length - 1 && (cl.endsWith(':') || /khẳng định|phát biểu|mệnh đề|đúng|sai/i.test(cl)));
                    (isCmd ? cmd : ctx).push(ln);
                });
                return [ctx.join(' ').trim(), cmd.join('\n').trim()].filter(Boolean).join('\n');
            }
            if (tc === 'DIEN_DAPAN') {
                const ctx = []; const cmd = [];
                lines.forEach((ln) => (/^(điền|hãy điền)\b.*:$/i.test(ln.replace(/^[#*_\s]+|[#*_\s]+$/g, '').trim()) ? cmd : ctx).push(ln));
                let ctxStr = ctx.join(' ').trim();
                if (ctxStr && !/[.?!:]$/.test(ctxStr)) ctxStr += '.';
                return [cmd.join('\n').trim(), ctxStr].filter(Boolean).join('\n');
            }
            return lines.join(' ').trim();
        };

        deBai = formatDeBaiParagraph(deBai, typeCode);
        if (isMultipleChoice) deBai = fixIncompleteQuestion(deBai);
        if (options.length > 0) options = options.map(capitalizeFirstLetter);

        let answerTitleStr = '';
        let answerContentStr = '';
        let parsedAnswerData = null;

        if (deBai.includes('____') && ansMatch && options.length === 0) {
            const rawAns = ansMatch[1].replace(/\$/g, '').trim();
            const numBlanks = (deBai.match(/____/g) || []).length;
            let ansParts = [rawAns];
            if (numBlanks > 1) {
                for (const delim of [/\s+và\s+|\s+and\s+/i, /\//, /;/, /,/]) {
                    if (ansParts.length >= numBlanks) break;
                    const next = [];
                    ansParts.forEach((p) => next.push(...p.split(delim).map((s) => s.trim()).filter(Boolean)));
                    if (next.length > ansParts.length) ansParts = next;
                }
            }
            answerTitleStr = ansParts.join(' | ');
            parsedAnswerData = rawAns;
            const repls = ansParts.map((part) => {
                const cp = part.replace(/\$/g, '').trim();
                const variants = [cp];
                if (/^-?\d+([.,]\d+)?$/.test(cp)) {
                    if (cp.startsWith('-')) variants.push('- ' + cp.substring(1));
                    const ns = cp.replace('-', '');
                    if (ns.length >= 4 && !ns.includes('.') && !ns.includes(',')) {
                        const ws = ns.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
                        variants.push(cp.startsWith('-') ? '-' + ws : ws);
                    }
                }
                return '__' + [...new Set(variants)].join('/') + '__';
            });
            let idx = 0;
            while (deBai.includes('____') && repls.length > 0) {
                deBai = deBai.replace('____', repls[idx % repls.length]);
                idx++;
            }
        } else if (ansMatch) {
            const rawAns = ansMatch[1].trim();
            if (isTrueFalse) {
                let tf = rawAns.toLowerCase().match(/(đúng|sai)/g);
                if (!tf || (tf.length !== 4 && tf.length !== options.length)) {
                    const ds = rawAns.match(/(Đ|S)/gi);
                    if (ds && (ds.length === 4 || ds.length === options.length)) tf = ds.map((x) => x.toUpperCase() === 'Đ' ? 'đúng' : 'sai');
                }
                if (tf && (tf.length === 4 || tf.length === options.length)) {
                    answerTitleStr = tf.map((x) => x === 'đúng' ? 'Đ' : 'S').join('  ');
                    parsedAnswerData = tf.map((x) => x === 'đúng');
                } else {
                    answerTitleStr = rawAns;
                    parsedAnswerData = rawAns;
                }
            } else if (isMultipleChoice) {
                const foundIndices = [];
                const parenRe = /\((?:_|\*\*|\*)?(?:đáp án|phương án|lựa chọn)[:\s]*(.*?)(?:_|\*\*|\*)?\)/gi;
                let pm;
                while ((pm = parenRe.exec(rawAns)) !== null) {
                    for (const ns of (pm[1].match(/\b([1-4]|[a-d])\b/gi) || [])) {
                        const num = /^[1-4]$/.test(ns) ? parseInt(ns, 10) : ({ a: 1, b: 2, c: 3, d: 4 }[ns.toLowerCase()]);
                        if (num && !foundIndices.includes(num)) foundIndices.push(num);
                    }
                }
                if (foundIndices.length === 0) {
                    const parts = rawAns.split(/\s+và\s+|\s+and\s+|,/i).map((p) => p.trim()).filter(Boolean);
                    for (const part of parts) {
                        let choiceNum = null;
                        const m1 = part.match(/(?:số|lựa chọn|phương án)\s*([1-4])/i);
                        const m2 = part.match(/(?:đáp án|phương án)\s*([A-D])/i);
                        if (m1) choiceNum = parseInt(m1[1], 10);
                        else if (m2) choiceNum = { A: 1, B: 2, C: 3, D: 4 }[m2[1].toUpperCase()];
                        if (!choiceNum) {
                            const cp = part.replace(/[\$\.\s]/g, '').toLowerCase();
                            if (/^[1-4]$/.test(cp)) choiceNum = parseInt(cp, 10);
                            else if (/^[a-d]$/i.test(cp)) choiceNum = { a: 1, b: 2, c: 3, d: 4 }[cp];
                            else if (cp) {
                                for (let i = 0; i < options.length; i++) {
                                    const co = options[i].replace(/[\$\.\s]/g, '').toLowerCase();
                                    if (co && (co.includes(cp) || cp.includes(co))) { choiceNum = i + 1; break; }
                                }
                            }
                        }
                        if (choiceNum && !foundIndices.includes(choiceNum)) foundIndices.push(choiceNum);
                    }
                }
                if (foundIndices.length === 1) {
                    const c = foundIndices[0];
                    answerTitleStr = `Lựa chọn ${c}`;
                    answerContentStr = options[c - 1];
                    parsedAnswerData = c;
                } else if (foundIndices.length > 1) {
                    foundIndices.sort((a, b) => a - b);
                    answerTitleStr = `Các lựa chọn: ${foundIndices.join(', ')}`;
                    answerContentStr = foundIndices.map((idx) => `${idx}: ${options[idx - 1]}`).join(' | ');
                    parsedAnswerData = foundIndices;
                } else {
                    answerTitleStr = 'Lựa chọn ?';
                    answerContentStr = rawAns;
                    parsedAnswerData = rawAns;
                }
            } else {
                answerTitleStr = rawAns;
                parsedAnswerData = rawAns;
            }
        }

        if (typeCode === 'DIEN_DAPAN' && deBai && !/[.?!:]$/.test(deBai.trim())) deBai = deBai.trim() + '.';

        return {
            parsedData: {
                typeCode,
                difficulty: diffVal,
                iid: iidVal,
                tags: tagVal,
                verb: verbVal,
                chapter: chapterVal,
                lesson: lessonVal,
                kct_content: kctContentVal,
                competency: competencyVal,
                metadata: metadataList,
                metadataMap,
                debai: deBai,
                goiy: formatSolutionSentencesLineByLine(hintText, typeCode),
                loigiai: formatSolutionSentencesLineByLine(solText, typeCode),
                options,
                correct_answer: parsedAnswerData,
                tikz_latex: tikzLatex,
                tikz_image: '',
                tikz_no_image: isNoImageTikz(tikzLatex)
            },
            questionTypeStr,
            typeColor,
            answerTitleStr,
            answerContentStr,
            isTrueFalse
        };
    }

    global.MEPParser = {
        escapeHtmlText,
        fixVietnameseTonePlacement,
        fixVietnameseOrthographyIY,
        parseGeminiOutputPure,
        extractSection4Metadata,
        extractRawLatexSection5,
        isNoImageTikz
    };
})(typeof window !== 'undefined' ? window : globalThis);
