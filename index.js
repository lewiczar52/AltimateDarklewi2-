import {
    default as makeWASocket,
    useMultiFileAuthState,
    fetchLatestBaileysVersion,
    DisconnectReason,
    Browsers,
    makeCacheableSignalKeyStore,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import pino from 'pino';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import qrcode from 'qrcode-terminal';
import axios from 'axios';
import ytSearch from 'yt-search';
import 'dotenv/config';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BOT_NAME = 'DARKLEWI 👿';
const OWNER_TAG = 'lewi';
const FOOTER = '\n\n*lewi999 is happy for you🙂*';
const PREFIX = process.env.PREFIX || '.';
const SESSION_DIR = path.join(__dirname, 'session');
const SETTINGS_FILE = path.join(__dirname, 'settings.json');
const START_TIME = Date.now();

if (!fs.existsSync(SESSION_DIR)) fs.mkdirSync(SESSION_DIR, { recursive: true });

const DEFAULT_SETTINGS = {
    autotyping: false,
    autorecording: false,
    autoviewstatus: false,
    autolikestatus: false,
    antidelete: false,
    statusReactEmoji: '💚',
};
let settings = { ...DEFAULT_SETTINGS };
try {
    if (fs.existsSync(SETTINGS_FILE)) {
        settings = { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) };
    }
} catch (_) {}
function saveSettings() {
    try { fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2)); }
    catch (e) { log('Failed to save settings:', e.message); }
}
function parseToggle(arg) {
    if (!arg) return null;
    const a = arg.toLowerCase();
    if (['on', 'true', '1', 'enable', 'yes'].includes(a)) return true;
    if (['off', 'false', '0', 'disable', 'no'].includes(a)) return false;
    return null;
}
function makeToggleHandler(key, label) {
    return async (ctx) => {
        const t = parseToggle(ctx.args[0]);
        if (t === null) {
            await reply(ctx.sock, ctx.jid, `*${label}* is currently *${settings[key] ? 'ON' : 'OFF'}*\n_Usage:_ .${key.toLowerCase()} on|off`, ctx.msg);
            return;
        }
        settings[key] = t;
        saveSettings();
        await reply(ctx.sock, ctx.jid, `*${label}* set to *${t ? 'ON' : 'OFF'}*`, ctx.msg);
    };
}

function log(...args) {
    console.log(`[${new Date().toISOString()}]`, ...args);
}

function formatUptime(ms) {
    const s = Math.floor(ms / 1000);
    const days = Math.floor(s / 86400);
    const hours = Math.floor((s % 86400) / 3600);
    const minutes = Math.floor((s % 3600) / 60);
    const seconds = s % 60;
    const parts = [];
    if (days) parts.push(`${days} days`);
    if (hours) parts.push(`${hours} hours`);
    parts.push(`${String(minutes).padStart(2, '0')} minutes`, `${String(seconds).padStart(2, '0')} seconds`);
    return parts.join(', ');
}

const SMALL_CAPS = {
    a: 'ᴀ', b: 'ʙ', c: 'ᴄ', d: 'ᴅ', e: 'ᴇ', f: 'ғ', g: 'ɢ', h: 'ʜ', i: 'ɪ',
    j: 'ᴊ', k: 'ᴋ', l: 'ʟ', m: 'ᴍ', n: 'ɴ', o: 'ᴏ', p: 'ᴘ', q: 'ǫ', r: 'ʀ',
    s: 's', t: 'ᴛ', u: 'ᴜ', v: 'ᴠ', w: 'ᴡ', x: 'x', y: 'ʏ', z: 'ᴢ',
};
function toSmallCaps(str) {
    return str.toLowerCase().split('').map(c => SMALL_CAPS[c] ?? c).join('');
}

function tryDecodeSession(raw) {
    if (!raw) return null;
    let data = raw.trim();
    if (data.includes('~')) data = data.split('~').slice(1).join('~');
    if (data.includes(';;;')) data = data.split(';;;').pop();
    try {
        const decoded = Buffer.from(data, 'base64').toString('utf8');
        const json = JSON.parse(decoded);
        if (json && typeof json === 'object') return json;
    } catch (_) {}
    try {
        const json = JSON.parse(data);
        if (json && typeof json === 'object') return json;
    } catch (_) {}
    return null;
}

function loadSessionFromEnv() {
    const credsPath = path.join(SESSION_DIR, 'creds.json');
    if (fs.existsSync(credsPath)) return true;
    const raw = process.env.SESSION_ID;
    if (!raw) return false;
    const creds = tryDecodeSession(raw);
    if (!creds) {
        log('SESSION_ID found but could not be decoded. Expected base64-encoded creds JSON.');
        return false;
    }
    fs.writeFileSync(credsPath, JSON.stringify(creds, null, 2));
    log('Session credentials written from SESSION_ID.');
    return true;
}

function getOwnerJid(sock) {
    const id = sock?.user?.id;
    if (!id) return null;
    return id.split(':')[0].split('@')[0] + '@s.whatsapp.net';
}

function isOwnerMessage(msg, sock) {
    if (msg.key.fromMe) return true;
    const ownerJid = getOwnerJid(sock);
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!ownerJid || !sender) return false;
    return sender.split('@')[0] === ownerJid.split('@')[0];
}

function getMessageText(msg) {
    const m = msg.message;
    if (!m) return '';
    return (
        m.conversation ||
        m.extendedTextMessage?.text ||
        m.imageMessage?.caption ||
        m.videoMessage?.caption ||
        m.documentMessage?.caption ||
        ''
    );
}

function getQuotedMessage(msg) {
    const ctx = msg.message?.extendedTextMessage?.contextInfo;
    if (!ctx?.quotedMessage) return null;
    return {
        key: {
            remoteJid: msg.key.remoteJid,
            id: ctx.stanzaId,
            participant: ctx.participant,
        },
        message: ctx.quotedMessage,
    };
}

function getMentions(msg) {
    return msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
}

function isGroup(jid) {
    return typeof jid === 'string' && jid.endsWith('@g.us');
}

function pick(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
}

const commands = new Map();
const categoryOrder = [];
const categoryMap = new Map();

function registerCommand(name, opts, handler) {
    if (typeof opts === 'function') {
        handler = opts;
        opts = {};
    }
    const key = name.toLowerCase();
    const category = opts.category || 'OTHER';
    commands.set(key, {
        handler,
        ownerOnly: !!opts.ownerOnly,
        groupOnly: !!opts.groupOnly,
        adminOnly: !!opts.adminOnly,
        category,
        description: opts.description || '',
    });
    if (!categoryMap.has(category)) {
        categoryMap.set(category, []);
        categoryOrder.push(category);
    }
    categoryMap.get(category).push(key);
}

async function reply(sock, jid, text, quoted) {
    return sock.sendMessage(jid, { text: text + FOOTER }, { quoted });
}

async function getGroupAdminInfo(sock, jid, requesterJid) {
    const meta = await sock.groupMetadata(jid);
    const admins = meta.participants.filter(p => p.admin).map(p => p.id);
    const botJid = (sock.user.id.split(':')[0] + '@s.whatsapp.net');
    const senderNum = (requesterJid || '').split('@')[0];
    const isSenderAdmin = admins.some(a => a.split('@')[0] === senderNum) || meta.participants.some(p => p.admin && p.id.split('@')[0] === senderNum);
    const isBotAdmin = admins.some(a => a.split('@')[0] === botJid.split('@')[0]);
    return { meta, admins, isSenderAdmin, isBotAdmin };
}

function parseTargets(args, mentions, quoted) {
    const targets = new Set();
    for (const m of mentions) targets.add(m);
    if (quoted?.key?.participant) targets.add(quoted.key.participant);
    for (const a of args) {
        const digits = a.replace(/\D/g, '');
        if (digits.length >= 6) targets.add(digits + '@s.whatsapp.net');
    }
    return [...targets];
}

// ============================================================
// MAIN
// ============================================================
registerCommand('ping', { category: 'MAIN' }, async (ctx) => {
    const start = Date.now();
    await reply(ctx.sock, ctx.jid, `Pong! latency ${Date.now() - start}ms`, ctx.msg);
});

registerCommand('ping2', { category: 'MAIN' }, async (ctx) => {
    const samples = [];
    for (let i = 0; i < 3; i++) {
        const t = Date.now();
        await new Promise(r => setImmediate(r));
        samples.push(Date.now() - t);
    }
    const avg = (samples.reduce((a, b) => a + b, 0) / samples.length).toFixed(2);
    await reply(ctx.sock, ctx.jid, `Pong2! event-loop avg ${avg}ms (samples: ${samples.join(', ')}ms)`, ctx.msg);
});

registerCommand('alive', { category: 'MAIN' }, async (ctx) => {
    const text =
        `*${BOT_NAME} is alive!*\n` +
        `*Owner:* ${OWNER_TAG}\n` +
        `*Uptime:* ${formatUptime(Date.now() - START_TIME)}\n` +
        `*Prefix:* ${PREFIX}\n` +
        `*Commands:* ${commands.size}`;
    await reply(ctx.sock, ctx.jid, text, ctx.msg);
});

registerCommand('owner', { category: 'MAIN' }, async (ctx) => {
    await reply(ctx.sock, ctx.jid, `*Owner:* ${OWNER_TAG}\n*Bot:* ${BOT_NAME}`, ctx.msg);
});

registerCommand('repo', { category: 'MAIN' }, async (ctx) => {
    await reply(ctx.sock, ctx.jid, `*${BOT_NAME}*\nA simple Baileys-based WhatsApp bot.`, ctx.msg);
});

registerCommand('fetch', { category: 'MAIN' }, async (ctx) => {
    const url = ctx.args[0];
    if (!url || !/^https?:\/\//.test(url)) {
        await reply(ctx.sock, ctx.jid, '_Usage:_ .fetch <url>', ctx.msg);
        return;
    }
    try {
        const res = await axios.get(url, { timeout: 15000, maxContentLength: 200_000, responseType: 'text', transformResponse: x => x });
        const body = String(res.data || '').slice(0, 1500);
        await reply(ctx.sock, ctx.jid, `*Status:* ${res.status}\n*Bytes:* ${String(res.data || '').length}\n\n${body}`, ctx.msg);
    } catch (e) {
        await reply(ctx.sock, ctx.jid, `_Fetch failed:_ ${e.message}`, ctx.msg);
    }
});

registerCommand('menu', { category: 'MAIN' }, async (ctx) => {
    const uptime = formatUptime(Date.now() - START_TIME);
    let body = '';
    for (const cat of categoryOrder) {
        body += `\n*◈═══〔 ${cat} 〕═══◈*\n`;
        for (const cmd of categoryMap.get(cat)) {
            body += `*⚡︎* ${toSmallCaps(cmd)}\n`;
        }
    }
    const text =
        `WELCOME TO ${BOT_NAME}\n` +
        `*╭══════════════════⊷*\n` +
        `*│ 👤 OWNER:* ${OWNER_TAG}\n` +
        `*│ 🚀 UPTIME:* ${uptime}\n` +
        `*│ 📂 COMMANDS:* ${commands.size}\n` +
        `*│ 🛠️ MODE:* public\n` +
        `*╰══════════════════⊷*\n` +
        body +
        `\n*──╼『 ${BOT_NAME} 』╾──*\n> *${toSmallCaps('powered by')} lewi999*`;
    await reply(ctx.sock, ctx.jid, text, ctx.msg);
});

// ============================================================
// UTILITY
// ============================================================
registerCommand('uptime', { category: 'UTILITY' }, async (ctx) => {
    await reply(ctx.sock, ctx.jid, `*Uptime:* ${formatUptime(Date.now() - START_TIME)}`, ctx.msg);
});

registerCommand('timenow', { category: 'UTILITY' }, async (ctx) => {
    await reply(ctx.sock, ctx.jid, `*Time (UTC):* ${new Date().toISOString()}`, ctx.msg);
});

registerCommand('date', { category: 'UTILITY' }, async (ctx) => {
    await reply(ctx.sock, ctx.jid, `*Date:* ${new Date().toUTCString()}`, ctx.msg);
});

registerCommand('id', { category: 'UTILITY' }, async (ctx) => {
    const sender = ctx.msg.key.participant || ctx.msg.key.remoteJid;
    await reply(ctx.sock, ctx.jid, `*Chat:* ${ctx.jid}\n*Sender:* ${sender}`, ctx.msg);
});

registerCommand('calculate', { category: 'UTILITY' }, async (ctx) => {
    const expr = ctx.args.join(' ').trim();
    if (!expr) { await reply(ctx.sock, ctx.jid, '_Usage:_ .calculate <expression>', ctx.msg); return; }
    if (!/^[\d\s+\-*/().%]+$/.test(expr)) {
        await reply(ctx.sock, ctx.jid, '_Only numbers and + - * / ( ) % are allowed._', ctx.msg);
        return;
    }
    try {
        const result = Function(`"use strict"; return (${expr});`)();
        await reply(ctx.sock, ctx.jid, `*Result:* ${result}`, ctx.msg);
    } catch (e) {
        await reply(ctx.sock, ctx.jid, `_Bad expression:_ ${e.message}`, ctx.msg);
    }
});

registerCommand('binary', { category: 'UTILITY' }, async (ctx) => {
    const text = ctx.args.join(' ');
    if (!text) { await reply(ctx.sock, ctx.jid, '_Usage:_ .binary <text>', ctx.msg); return; }
    const out = [...text].map(c => c.charCodeAt(0).toString(2).padStart(8, '0')).join(' ');
    await reply(ctx.sock, ctx.jid, out, ctx.msg);
});

registerCommand('dbinary', { category: 'UTILITY' }, async (ctx) => {
    const txt = ctx.args.join(' ').trim();
    if (!txt) { await reply(ctx.sock, ctx.jid, '_Usage:_ .dbinary <0/1 groups>', ctx.msg); return; }
    try {
        const out = txt.split(/\s+/).map(b => String.fromCharCode(parseInt(b, 2))).join('');
        await reply(ctx.sock, ctx.jid, out, ctx.msg);
    } catch (e) {
        await reply(ctx.sock, ctx.jid, `_Decode failed:_ ${e.message}`, ctx.msg);
    }
});

registerCommand('base64', { category: 'UTILITY' }, async (ctx) => {
    const text = ctx.args.join(' ');
    if (!text) { await reply(ctx.sock, ctx.jid, '_Usage:_ .base64 <text>', ctx.msg); return; }
    await reply(ctx.sock, ctx.jid, Buffer.from(text, 'utf8').toString('base64'), ctx.msg);
});

registerCommand('unbase64', { category: 'UTILITY' }, async (ctx) => {
    const text = ctx.args.join(' ');
    if (!text) { await reply(ctx.sock, ctx.jid, '_Usage:_ .unbase64 <base64>', ctx.msg); return; }
    try { await reply(ctx.sock, ctx.jid, Buffer.from(text, 'base64').toString('utf8'), ctx.msg); }
    catch (e) { await reply(ctx.sock, ctx.jid, `_Decode failed:_ ${e.message}`, ctx.msg); }
});

registerCommand('urlencode', { category: 'UTILITY' }, async (ctx) => {
    const text = ctx.args.join(' ');
    if (!text) { await reply(ctx.sock, ctx.jid, '_Usage:_ .urlencode <text>', ctx.msg); return; }
    await reply(ctx.sock, ctx.jid, encodeURIComponent(text), ctx.msg);
});

registerCommand('urldecode', { category: 'UTILITY' }, async (ctx) => {
    const text = ctx.args.join(' ');
    if (!text) { await reply(ctx.sock, ctx.jid, '_Usage:_ .urldecode <text>', ctx.msg); return; }
    try { await reply(ctx.sock, ctx.jid, decodeURIComponent(text), ctx.msg); }
    catch (e) { await reply(ctx.sock, ctx.jid, `_Decode failed:_ ${e.message}`, ctx.msg); }
});

registerCommand('rcolor', { category: 'UTILITY' }, async (ctx) => {
    const hex = '#' + Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0');
    await reply(ctx.sock, ctx.jid, `*Random color:* ${hex.toUpperCase()}`, ctx.msg);
});

registerCommand('readmore', { category: 'UTILITY' }, async (ctx) => {
    const txt = ctx.args.join(' ');
    const [head, ...rest] = txt.split('|');
    const tail = rest.join('|') || '...';
    await reply(ctx.sock, ctx.jid, `${head || 'Click to read'}\u200E${'\u200E'.repeat(4001)}${tail}`, ctx.msg);
});

registerCommand('wikipedia', { category: 'UTILITY' }, async (ctx) => {
    const q = ctx.args.join(' ').trim();
    if (!q) { await reply(ctx.sock, ctx.jid, '_Usage:_ .wikipedia <topic>', ctx.msg); return; }
    try {
        const res = await axios.get(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(q)}`, { timeout: 12000 });
        const d = res.data;
        await reply(ctx.sock, ctx.jid, `*${d.title}*\n\n${d.extract || '(no summary)'}\n\n${d.content_urls?.desktop?.page || ''}`, ctx.msg);
    } catch (e) {
        await reply(ctx.sock, ctx.jid, `_No Wikipedia entry found._`, ctx.msg);
    }
});

registerCommand('define', { category: 'UTILITY' }, async (ctx) => {
    const word = ctx.args[0];
    if (!word) { await reply(ctx.sock, ctx.jid, '_Usage:_ .define <word>', ctx.msg); return; }
    try {
        const res = await axios.get(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`, { timeout: 12000 });
        const entry = res.data?.[0];
        if (!entry) throw new Error('no entry');
        const lines = [`*${entry.word}*  ${entry.phonetic || ''}`.trim()];
        for (const m of entry.meanings.slice(0, 3)) {
            lines.push(`\n_${m.partOfSpeech}_`);
            for (const d of m.definitions.slice(0, 2)) lines.push(`• ${d.definition}`);
        }
        await reply(ctx.sock, ctx.jid, lines.join('\n'), ctx.msg);
    } catch (e) {
        await reply(ctx.sock, ctx.jid, `_No definition found._`, ctx.msg);
    }
});

registerCommand('countryinfo', { category: 'UTILITY' }, async (ctx) => {
    const q = ctx.args.join(' ').trim();
    if (!q) { await reply(ctx.sock, ctx.jid, '_Usage:_ .countryinfo <country>', ctx.msg); return; }
    try {
        const res = await axios.get(`https://restcountries.com/v3.1/name/${encodeURIComponent(q)}`, { timeout: 12000 });
        const c = res.data?.[0];
        if (!c) throw new Error('not found');
        const out =
            `*${c.name?.common}* ${c.flag || ''}\n` +
            `*Official:* ${c.name?.official}\n` +
            `*Capital:* ${(c.capital || []).join(', ')}\n` +
            `*Region:* ${c.region} / ${c.subregion || ''}\n` +
            `*Population:* ${c.population?.toLocaleString()}\n` +
            `*Area:* ${c.area?.toLocaleString()} km²\n` +
            `*Languages:* ${Object.values(c.languages || {}).join(', ')}\n` +
            `*Currencies:* ${Object.values(c.currencies || {}).map(x => x.name).join(', ')}\n` +
            `*Timezones:* ${(c.timezones || []).slice(0, 3).join(', ')}`;
        await reply(ctx.sock, ctx.jid, out, ctx.msg);
    } catch (e) {
        await reply(ctx.sock, ctx.jid, `_Country not found._`, ctx.msg);
    }
});

// ============================================================
// FUN
// ============================================================
const JOKES = [
    'Why don\'t scientists trust atoms? Because they make up everything.',
    'I told my computer I needed a break, and it said "no problem — I\'ll go to sleep."',
    'Parallel lines have so much in common… it\'s a shame they\'ll never meet.',
    'I would tell you a UDP joke, but you might not get it.',
    'There are 10 kinds of people in the world: those who understand binary and those who don\'t.',
    'Why did the developer go broke? Because he used up all his cache.',
];
const QUOTES = [
    '"The best way to predict the future is to invent it." — Alan Kay',
    '"Simplicity is the soul of efficiency." — Austin Freeman',
    '"Code is like humor. When you have to explain it, it\'s bad." — Cory House',
    '"First, solve the problem. Then, write the code." — John Johnson',
    '"Make it work, make it right, make it fast." — Kent Beck',
];
const EIGHTBALL = [
    'It is certain.', 'Without a doubt.', 'Yes — definitely.', 'You may rely on it.',
    'As I see it, yes.', 'Most likely.', 'Outlook good.', 'Yes.',
    'Reply hazy, try again.', 'Ask again later.', 'Better not tell you now.',
    'Cannot predict now.', 'Concentrate and ask again.',
    'Don\'t count on it.', 'My reply is no.', 'My sources say no.',
    'Outlook not so good.', 'Very doubtful.',
];
const COMPLIMENTS = [
    'You light up every room you walk into.',
    'Your ideas are gold.',
    'You make difficult things look easy.',
    'You bring out the best in people.',
    'You are doing better than you think.',
];
const CHARACTERS = [
    'Curious explorer 🧭', 'Quiet genius 🧠', 'Loyal friend 🤝',
    'Bold dreamer ✨', 'Calm strategist ♟️', 'Wild creator 🎨',
];
const RANDOM_EMOJIS = '😀 😎 🤖 🚀 🔥 🌟 🎯 🎉 💡 🧠 🦾 🍕 🌈 🎵 ⚡ 🌙 ☕ 🛸'.split(' ');

registerCommand('joke', { category: 'FUN' }, async (ctx) => {
    await reply(ctx.sock, ctx.jid, pick(JOKES), ctx.msg);
});
registerCommand('quote', { category: 'FUN' }, async (ctx) => {
    await reply(ctx.sock, ctx.jid, pick(QUOTES), ctx.msg);
});
registerCommand('8ball', { category: 'FUN' }, async (ctx) => {
    if (!ctx.args.length) { await reply(ctx.sock, ctx.jid, '_Usage:_ .8ball <question>', ctx.msg); return; }
    await reply(ctx.sock, ctx.jid, `🎱 ${pick(EIGHTBALL)}`, ctx.msg);
});
registerCommand('compliment', { category: 'FUN' }, async (ctx) => {
    await reply(ctx.sock, ctx.jid, pick(COMPLIMENTS), ctx.msg);
});
registerCommand('character', { category: 'FUN' }, async (ctx) => {
    await reply(ctx.sock, ctx.jid, `*Your character:* ${pick(CHARACTERS)}`, ctx.msg);
});
registerCommand('emoji', { category: 'FUN' }, async (ctx) => {
    const n = Math.min(20, parseInt(ctx.args[0], 10) || 5);
    const out = Array.from({ length: n }, () => pick(RANDOM_EMOJIS)).join(' ');
    await reply(ctx.sock, ctx.jid, out, ctx.msg);
});
registerCommand('lovetest', { category: 'FUN' }, async (ctx) => {
    const a = ctx.args[0] || 'me';
    const b = ctx.args.slice(1).join(' ') || 'you';
    const pct = Math.floor(Math.random() * 101);
    await reply(ctx.sock, ctx.jid, `💕 *${a}* + *${b}* = *${pct}%* love match`, ctx.msg);
});
registerCommand('compatibility', { category: 'FUN' }, async (ctx) => {
    const a = ctx.args[0] || 'A';
    const b = ctx.args.slice(1).join(' ') || 'B';
    const pct = Math.floor(Math.random() * 101);
    await reply(ctx.sock, ctx.jid, `🤝 *${a}* and *${b}* compatibility: *${pct}%*`, ctx.msg);
});
registerCommand('aura', { category: 'FUN' }, async (ctx) => {
    const colors = ['Crimson', 'Azure', 'Gold', 'Emerald', 'Violet', 'Silver', 'Obsidian'];
    const pct = Math.floor(Math.random() * 9001);
    await reply(ctx.sock, ctx.jid, `✨ Your aura: *${pick(colors)}*  (+${pct} aura points)`, ctx.msg);
});

// ============================================================
// TOOLS
// ============================================================
registerCommand('tiny', { category: 'TOOLS' }, async (ctx) => {
    const url = ctx.args[0];
    if (!url || !/^https?:\/\//.test(url)) { await reply(ctx.sock, ctx.jid, '_Usage:_ .tiny <url>', ctx.msg); return; }
    try {
        const res = await axios.get(`https://tinyurl.com/api-create.php?url=${encodeURIComponent(url)}`, { timeout: 12000, responseType: 'text', transformResponse: x => x });
        await reply(ctx.sock, ctx.jid, `*Short URL:* ${res.data}`, ctx.msg);
    } catch (e) {
        await reply(ctx.sock, ctx.jid, `_Shorten failed:_ ${e.message}`, ctx.msg);
    }
});

registerCommand('npm', { category: 'TOOLS' }, async (ctx) => {
    const pkg = ctx.args[0];
    if (!pkg) { await reply(ctx.sock, ctx.jid, '_Usage:_ .npm <package>', ctx.msg); return; }
    try {
        const res = await axios.get(`https://registry.npmjs.org/${encodeURIComponent(pkg)}`, { timeout: 12000 });
        const d = res.data;
        const latest = d['dist-tags']?.latest;
        const v = d.versions?.[latest] || {};
        const out =
            `*${d.name}* @ ${latest}\n` +
            `${d.description || ''}\n\n` +
            `*Author:* ${typeof d.author === 'object' ? d.author.name : d.author || 'n/a'}\n` +
            `*License:* ${v.license || d.license || 'n/a'}\n` +
            `*Homepage:* ${d.homepage || 'n/a'}\n` +
            `*Repo:* ${typeof d.repository === 'object' ? d.repository.url : d.repository || 'n/a'}`;
        await reply(ctx.sock, ctx.jid, out, ctx.msg);
    } catch (e) {
        await reply(ctx.sock, ctx.jid, `_Package not found._`, ctx.msg);
    }
});

registerCommand('savecontact', { category: 'TOOLS' }, async (ctx) => {
    const name = ctx.args.slice(0, -1).join(' ').trim();
    const number = (ctx.args[ctx.args.length - 1] || '').replace(/\D/g, '');
    if (!name || !number) { await reply(ctx.sock, ctx.jid, '_Usage:_ .savecontact <name> <number>', ctx.msg); return; }
    const vcard =
        'BEGIN:VCARD\nVERSION:3.0\n' +
        `FN:${name}\n` +
        `TEL;type=CELL;type=VOICE;waid=${number}:+${number}\n` +
        'END:VCARD';
    await ctx.sock.sendMessage(ctx.jid, {
        contacts: { displayName: name, contacts: [{ vcard }] },
    }, { quoted: ctx.msg });
    await reply(ctx.sock, ctx.jid, `_Contact card sent for ${name}._`, ctx.msg);
});

// ============================================================
// SEARCH
// ============================================================
registerCommand('yts', { category: 'SEARCH' }, async (ctx) => {
    const q = ctx.args.join(' ').trim();
    if (!q) { await reply(ctx.sock, ctx.jid, '_Usage:_ .yts <query>', ctx.msg); return; }
    try {
        const r = await ytSearch(q);
        const top = (r.videos || []).slice(0, 5);
        if (!top.length) throw new Error('no results');
        const out = top.map((v, i) =>
            `${i + 1}. *${v.title}*\n   ${v.author?.name || ''} | ${v.timestamp || ''} | ${v.views?.toLocaleString() || 0} views\n   ${v.url}`).join('\n\n');
        await reply(ctx.sock, ctx.jid, out, ctx.msg);
    } catch (e) {
        await reply(ctx.sock, ctx.jid, `_Search failed:_ ${e.message}`, ctx.msg);
    }
});

registerCommand('ytstalk', { category: 'SEARCH' }, async (ctx) => {
    const handle = ctx.args[0];
    if (!handle) { await reply(ctx.sock, ctx.jid, '_Usage:_ .ytstalk <channel name>', ctx.msg); return; }
    try {
        const r = await ytSearch({ search: handle });
        const ch = r.channels?.[0];
        if (!ch) throw new Error('no channel');
        const out =
            `*${ch.name}*\n` +
            `${ch.url}\n` +
            `*Subscribers:* ${ch.subCountLabel || 'n/a'}\n` +
            `*Videos:* ${ch.videoCountLabel || 'n/a'}`;
        await reply(ctx.sock, ctx.jid, out, ctx.msg);
    } catch (e) {
        await reply(ctx.sock, ctx.jid, `_Channel not found._`, ctx.msg);
    }
});

async function fetchYtMp3(videoUrl) {
    const apis = [
        {
            url: `https://api.davidcyriltech.my.id/youtube/mp3?url=${encodeURIComponent(videoUrl)}`,
            extract: d => d?.result?.download_url || d?.result?.downloadUrl,
        },
        {
            url: `https://api.giftedtech.web.id/api/download/dlmp3?apikey=gifted&url=${encodeURIComponent(videoUrl)}`,
            extract: d => d?.result?.download_url || d?.result?.url || d?.data?.url,
        },
        {
            url: `https://api.siputzx.my.id/api/d/ytmp3?url=${encodeURIComponent(videoUrl)}`,
            extract: d => d?.data?.dl || d?.data?.url || d?.result?.url,
        },
        {
            url: `https://api.diioffc.web.id/api/download/ytmp3?url=${encodeURIComponent(videoUrl)}`,
            extract: d => d?.result?.downloadUrl || d?.result?.url,
        },
        {
            url: `https://api.dreaded.site/api/ytdl/audio?url=${encodeURIComponent(videoUrl)}`,
            extract: d => d?.result?.url || d?.result?.downloadUrl,
        },
    ];
    for (const a of apis) {
        try {
            const res = await axios.get(a.url, { timeout: 30000, validateStatus: () => true });
            if (res.status >= 200 && res.status < 300) {
                const link = a.extract(res.data);
                if (link && /^https?:\/\//.test(link)) return link;
            }
        } catch (_) {}
    }
    return null;
}

registerCommand('play', { category: 'SEARCH' }, async (ctx) => {
    const q = ctx.args.join(' ').trim();
    if (!q) { await reply(ctx.sock, ctx.jid, '_Usage:_ .play <song name>', ctx.msg); return; }
    try {
        const r = await ytSearch(q);
        const v = (r.videos || [])[0];
        if (!v) { await reply(ctx.sock, ctx.jid, '_No results found._', ctx.msg); return; }
        await reply(ctx.sock, ctx.jid,
            `🎵 *${v.title}*\n*Channel:* ${v.author?.name || 'n/a'}\n*Duration:* ${v.timestamp || 'n/a'}\n*Views:* ${(v.views || 0).toLocaleString()}\n${v.url}\n\n_Downloading audio, please wait..._`,
            ctx.msg);
        try {
            await ctx.sock.sendMessage(ctx.jid, { image: { url: v.thumbnail }, caption: `*${v.title}*` }, { quoted: ctx.msg });
        } catch (_) {}
        const mp3Url = await fetchYtMp3(v.url);
        if (!mp3Url) { await reply(ctx.sock, ctx.jid, '_All download providers failed. Please try again later._', ctx.msg); return; }
        await ctx.sock.sendMessage(ctx.jid, {
            audio: { url: mp3Url },
            mimetype: 'audio/mpeg',
            ptt: false,
            fileName: `${v.title.replace(/[^\w\s-]/g, '').slice(0, 60)}.mp3`,
        }, { quoted: ctx.msg });
    } catch (e) {
        await reply(ctx.sock, ctx.jid, `_Play failed:_ ${e.message}`, ctx.msg);
    }
});

// ============================================================
// GROUP
// ============================================================
async function ensureGroupAdmin(ctx) {
    if (!isGroup(ctx.jid)) { await reply(ctx.sock, ctx.jid, '_This command only works in groups._', ctx.msg); return null; }
    const sender = ctx.msg.key.participant || ctx.msg.key.remoteJid;
    const info = await getGroupAdminInfo(ctx.sock, ctx.jid, sender);
    if (!info.isSenderAdmin && !ctx.msg.key.fromMe) { await reply(ctx.sock, ctx.jid, '_Group admins only._', ctx.msg); return null; }
    if (!info.isBotAdmin) { await reply(ctx.sock, ctx.jid, '_Bot must be a group admin to do this._', ctx.msg); return null; }
    return info;
}

registerCommand('ginfo', { category: 'GROUP', groupOnly: true }, async (ctx) => {
    if (!isGroup(ctx.jid)) { await reply(ctx.sock, ctx.jid, '_Group only._', ctx.msg); return; }
    const meta = await ctx.sock.groupMetadata(ctx.jid);
    const admins = meta.participants.filter(p => p.admin).length;
    await reply(ctx.sock, ctx.jid,
        `*${meta.subject}*\n${meta.desc?.toString() || ''}\n\n*Members:* ${meta.participants.length}\n*Admins:* ${admins}\n*Created:* ${new Date((meta.creation || 0) * 1000).toUTCString()}`,
        ctx.msg);
});

registerCommand('tagall', { category: 'GROUP', groupOnly: true }, async (ctx) => {
    const info = await ensureGroupAdmin(ctx);
    if (!info) return;
    const note = ctx.args.join(' ') || 'Attention everyone';
    const mentions = info.meta.participants.map(p => p.id);
    let body = `*${note}*\n\n`;
    for (const m of mentions) body += `• @${m.split('@')[0]}\n`;
    await ctx.sock.sendMessage(ctx.jid, { text: body + FOOTER, mentions }, { quoted: ctx.msg });
});

registerCommand('hidetag', { category: 'GROUP', groupOnly: true }, async (ctx) => {
    const info = await ensureGroupAdmin(ctx);
    if (!info) return;
    const text = ctx.args.join(' ') || ' ';
    const mentions = info.meta.participants.map(p => p.id);
    await ctx.sock.sendMessage(ctx.jid, { text: text + FOOTER, mentions });
});

registerCommand('tagadmins', { category: 'GROUP', groupOnly: true }, async (ctx) => {
    if (!isGroup(ctx.jid)) { await reply(ctx.sock, ctx.jid, '_Group only._', ctx.msg); return; }
    const meta = await ctx.sock.groupMetadata(ctx.jid);
    const admins = meta.participants.filter(p => p.admin).map(p => p.id);
    if (!admins.length) { await reply(ctx.sock, ctx.jid, '_No admins found._', ctx.msg); return; }
    let body = `*Admins of ${meta.subject}*\n\n`;
    for (const a of admins) body += `• @${a.split('@')[0]}\n`;
    await ctx.sock.sendMessage(ctx.jid, { text: body + FOOTER, mentions: admins }, { quoted: ctx.msg });
});

registerCommand('link', { category: 'GROUP', groupOnly: true }, async (ctx) => {
    const info = await ensureGroupAdmin(ctx);
    if (!info) return;
    const code = await ctx.sock.groupInviteCode(ctx.jid);
    await reply(ctx.sock, ctx.jid, `https://chat.whatsapp.com/${code}`, ctx.msg);
});

registerCommand('revoke', { category: 'GROUP', groupOnly: true }, async (ctx) => {
    const info = await ensureGroupAdmin(ctx);
    if (!info) return;
    const code = await ctx.sock.groupRevokeInvite(ctx.jid);
    await reply(ctx.sock, ctx.jid, `_Invite revoked._ New link: https://chat.whatsapp.com/${code}`, ctx.msg);
});

registerCommand('mute', { category: 'GROUP', groupOnly: true }, async (ctx) => {
    const info = await ensureGroupAdmin(ctx);
    if (!info) return;
    await ctx.sock.groupSettingUpdate(ctx.jid, 'announcement');
    await reply(ctx.sock, ctx.jid, '_Group muted (admins only can message)._', ctx.msg);
});

registerCommand('unmute', { category: 'GROUP', groupOnly: true }, async (ctx) => {
    const info = await ensureGroupAdmin(ctx);
    if (!info) return;
    await ctx.sock.groupSettingUpdate(ctx.jid, 'not_announcement');
    await reply(ctx.sock, ctx.jid, '_Group unmuted (everyone can message)._', ctx.msg);
});

registerCommand('updategname', { category: 'GROUP', groupOnly: true }, async (ctx) => {
    const info = await ensureGroupAdmin(ctx);
    if (!info) return;
    const name = ctx.args.join(' ').trim();
    if (!name) { await reply(ctx.sock, ctx.jid, '_Usage:_ .updategname <new name>', ctx.msg); return; }
    await ctx.sock.groupUpdateSubject(ctx.jid, name);
    await reply(ctx.sock, ctx.jid, `_Group name updated._`, ctx.msg);
});

registerCommand('updategdesc', { category: 'GROUP', groupOnly: true }, async (ctx) => {
    const info = await ensureGroupAdmin(ctx);
    if (!info) return;
    const desc = ctx.args.join(' ');
    await ctx.sock.groupUpdateDescription(ctx.jid, desc);
    await reply(ctx.sock, ctx.jid, `_Group description updated._`, ctx.msg);
});

registerCommand('kick', { category: 'GROUP', groupOnly: true }, async (ctx) => {
    const info = await ensureGroupAdmin(ctx);
    if (!info) return;
    const targets = parseTargets(ctx.args, getMentions(ctx.msg), getQuotedMessage(ctx.msg));
    if (!targets.length) { await reply(ctx.sock, ctx.jid, '_Tag, reply or pass numbers to kick._', ctx.msg); return; }
    await ctx.sock.groupParticipantsUpdate(ctx.jid, targets, 'remove');
    await reply(ctx.sock, ctx.jid, `_Removed ${targets.length} member(s)._`, ctx.msg);
});

registerCommand('add', { category: 'GROUP', groupOnly: true }, async (ctx) => {
    const info = await ensureGroupAdmin(ctx);
    if (!info) return;
    const targets = parseTargets(ctx.args, getMentions(ctx.msg), getQuotedMessage(ctx.msg));
    if (!targets.length) { await reply(ctx.sock, ctx.jid, '_Pass numbers to add._', ctx.msg); return; }
    const r = await ctx.sock.groupParticipantsUpdate(ctx.jid, targets, 'add');
    await reply(ctx.sock, ctx.jid, `_Add result: ${r.map(x => `${x.jid.split('@')[0]}=${x.status}`).join(', ')}_`, ctx.msg);
});

registerCommand('promote', { category: 'GROUP', groupOnly: true }, async (ctx) => {
    const info = await ensureGroupAdmin(ctx);
    if (!info) return;
    const targets = parseTargets(ctx.args, getMentions(ctx.msg), getQuotedMessage(ctx.msg));
    if (!targets.length) { await reply(ctx.sock, ctx.jid, '_Tag, reply or pass numbers to promote._', ctx.msg); return; }
    await ctx.sock.groupParticipantsUpdate(ctx.jid, targets, 'promote');
    await reply(ctx.sock, ctx.jid, `_Promoted ${targets.length}._`, ctx.msg);
});

registerCommand('demote', { category: 'GROUP', groupOnly: true }, async (ctx) => {
    const info = await ensureGroupAdmin(ctx);
    if (!info) return;
    const targets = parseTargets(ctx.args, getMentions(ctx.msg), getQuotedMessage(ctx.msg));
    if (!targets.length) { await reply(ctx.sock, ctx.jid, '_Tag, reply or pass numbers to demote._', ctx.msg); return; }
    await ctx.sock.groupParticipantsUpdate(ctx.jid, targets, 'demote');
    await reply(ctx.sock, ctx.jid, `_Demoted ${targets.length}._`, ctx.msg);
});

registerCommand('out', { category: 'GROUP', groupOnly: true }, async (ctx) => {
    if (!isGroup(ctx.jid)) { await reply(ctx.sock, ctx.jid, '_Group only._', ctx.msg); return; }
    if (!ctx.msg.key.fromMe) { await reply(ctx.sock, ctx.jid, '_Owner only._', ctx.msg); return; }
    await reply(ctx.sock, ctx.jid, '_Leaving the group._', ctx.msg);
    await ctx.sock.groupLeave(ctx.jid);
});

registerCommand('delete', { category: 'GROUP', groupOnly: true }, async (ctx) => {
    const quoted = getQuotedMessage(ctx.msg);
    if (!quoted) { await reply(ctx.sock, ctx.jid, '_Reply to a message to delete it._', ctx.msg); return; }
    await ctx.sock.sendMessage(ctx.jid, { delete: quoted.key });
});

// ============================================================
// OWNER (session owner only)
// ============================================================
registerCommand('block', { category: 'OWNER', ownerOnly: true }, async (ctx) => {
    const targets = parseTargets(ctx.args, getMentions(ctx.msg), getQuotedMessage(ctx.msg));
    if (!targets.length) { await reply(ctx.sock, ctx.jid, '_Pass a number, mention or reply._', ctx.msg); return; }
    for (const t of targets) await ctx.sock.updateBlockStatus(t, 'block');
    await reply(ctx.sock, ctx.jid, `_Blocked ${targets.length}._`, ctx.msg);
});

registerCommand('unblock', { category: 'OWNER', ownerOnly: true }, async (ctx) => {
    const targets = parseTargets(ctx.args, getMentions(ctx.msg), getQuotedMessage(ctx.msg));
    if (!targets.length) { await reply(ctx.sock, ctx.jid, '_Pass a number, mention or reply._', ctx.msg); return; }
    for (const t of targets) await ctx.sock.updateBlockStatus(t, 'unblock');
    await reply(ctx.sock, ctx.jid, `_Unblocked ${targets.length}._`, ctx.msg);
});

registerCommand('leave', { category: 'OWNER', ownerOnly: true }, async (ctx) => {
    if (!isGroup(ctx.jid)) { await reply(ctx.sock, ctx.jid, '_Use this inside a group._', ctx.msg); return; }
    await reply(ctx.sock, ctx.jid, '_Leaving._', ctx.msg);
    await ctx.sock.groupLeave(ctx.jid);
});

registerCommand('count', { category: 'OWNER', ownerOnly: true }, async (ctx) => {
    if (!isGroup(ctx.jid)) { await reply(ctx.sock, ctx.jid, '_Group only._', ctx.msg); return; }
    const meta = await ctx.sock.groupMetadata(ctx.jid);
    await reply(ctx.sock, ctx.jid, `*Members:* ${meta.participants.length}`, ctx.msg);
});

// ============================================================
// SETTINGS (auto features — session owner only)
// ============================================================
registerCommand('autotyping',     { category: 'SETTINGS', ownerOnly: true }, makeToggleHandler('autotyping',     'Auto-typing'));
registerCommand('autorecording',  { category: 'SETTINGS', ownerOnly: true }, makeToggleHandler('autorecording',  'Auto-recording'));
registerCommand('autorecoding',   { category: 'SETTINGS', ownerOnly: true }, makeToggleHandler('autorecording',  'Auto-recording'));
registerCommand('autoviewstatus', { category: 'SETTINGS', ownerOnly: true }, makeToggleHandler('autoviewstatus', 'Auto-view-status'));
registerCommand('autolikestatus', { category: 'SETTINGS', ownerOnly: true }, makeToggleHandler('autolikestatus', 'Auto-like-status'));
registerCommand('antidelete',     { category: 'SETTINGS', ownerOnly: true }, makeToggleHandler('antidelete',     'Anti-delete'));

registerCommand('settings', { category: 'SETTINGS', ownerOnly: true }, async (ctx) => {
    const out =
        `*${BOT_NAME} settings*\n` +
        `• autotyping: *${settings.autotyping ? 'ON' : 'OFF'}*\n` +
        `• autorecording: *${settings.autorecording ? 'ON' : 'OFF'}*\n` +
        `• autoviewstatus: *${settings.autoviewstatus ? 'ON' : 'OFF'}*\n` +
        `• autolikestatus: *${settings.autolikestatus ? 'ON' : 'OFF'}*\n` +
        `• antidelete: *${settings.antidelete ? 'ON' : 'OFF'}*\n` +
        `• statusReactEmoji: ${settings.statusReactEmoji}`;
    await reply(ctx.sock, ctx.jid, out, ctx.msg);
});

// ============================================================
// Anti-delete cache
// ============================================================
const messageCache = new Map(); // id -> { msg, ts }
const CACHE_TTL = 30 * 60 * 1000;
const CACHE_MAX = 800;
function cacheMessage(msg) {
    const id = msg?.key?.id;
    if (!id || !msg.message) return;
    if (msg.message.protocolMessage) return;
    messageCache.set(id, { msg, ts: Date.now() });
    if (messageCache.size > CACHE_MAX) {
        const firstKey = messageCache.keys().next().value;
        if (firstKey) messageCache.delete(firstKey);
    }
}
setInterval(() => {
    const cutoff = Date.now() - CACHE_TTL;
    for (const [k, v] of messageCache) if (v.ts < cutoff) messageCache.delete(k);
}, 5 * 60 * 1000).unref?.();

function ownerSelfJid(sock) {
    const id = sock?.user?.id || '';
    const num = id.split(':')[0].split('@')[0];
    return num ? `${num}@s.whatsapp.net` : id;
}

async function handleAntiDelete(sock, msg) {
    try {
        const proto = msg?.message?.protocolMessage;
        if (!proto) return false;
        if (proto.type !== 0 && proto.type !== 'REVOKE') return true;
        if (!settings.antidelete) return true;
        const original = messageCache.get(proto.key?.id);
        if (!original) return true;
        const orig = original.msg;
        const chat = orig.key.remoteJid;
        const senderJid = orig.key.participant || chat;
        const senderNum = senderJid?.split('@')[0] || 'unknown';
        const inGroup = chat?.endsWith('@g.us');
        const deletedText = getMessageText(orig) || '_(non-text content — likely media or sticker)_';
        let groupName = '';
        if (inGroup) {
            try { groupName = (await sock.groupMetadata(chat))?.subject || chat; }
            catch (_) { groupName = chat; }
        }
        const header =
            `*🛡 Anti-delete*\n` +
            `*From:* @${senderNum}\n` +
            (inGroup ? `*Group:* ${groupName}\n` : '') +
            `*Time:* ${new Date((orig.messageTimestamp || 0) * 1000).toLocaleString()}\n\n` +
            `*Deleted message:*\n${deletedText}`;
        const ownerJid = ownerSelfJid(sock);
        await sock.sendMessage(ownerJid, { text: header + FOOTER, mentions: [senderJid].filter(Boolean) });
        return true;
    } catch (e) {
        log('Anti-delete error:', e?.message || e);
        return false;
    }
}

// ============================================================
// Auto actions (typing / recording / status view / status like)
// ============================================================
async function handleAutoActions(sock, msg) {
    try {
        if (!msg?.message) return;
        const jid = msg.key.remoteJid;
        if (jid === 'status@broadcast') {
            if (settings.autoviewstatus) {
                try { await sock.readMessages([msg.key]); } catch (_) {}
            }
            if (settings.autolikestatus) {
                try {
                    await sock.sendMessage(jid, {
                        react: { text: settings.statusReactEmoji || '💚', key: msg.key },
                    }, { statusJidList: [msg.key.participant].filter(Boolean) });
                } catch (_) {
                    try {
                        await sock.sendMessage(jid, { react: { text: settings.statusReactEmoji || '💚', key: msg.key } });
                    } catch (_) {}
                }
            }
            return;
        }
        if (msg.key.fromMe) return;
        if (settings.autorecording) {
            try {
                await sock.sendPresenceUpdate('recording', jid);
                setTimeout(() => sock.sendPresenceUpdate('paused', jid).catch(() => {}), 10000);
            } catch (_) {}
        } else if (settings.autotyping) {
            try {
                await sock.sendPresenceUpdate('composing', jid);
                setTimeout(() => sock.sendPresenceUpdate('paused', jid).catch(() => {}), 10000);
            } catch (_) {}
        }
    } catch (e) {
        log('Auto-action error:', e?.message || e);
    }
}

// ============================================================
// Dispatcher
// ============================================================
async function handleMessage(sock, msg) {
    try {
        if (!msg.message || msg.key.remoteJid === 'status@broadcast') return;
        const text = getMessageText(msg).trim();
        if (!text) return;
        if (!text.startsWith(PREFIX)) return;
        const body = text.slice(PREFIX.length).trim();
        if (!body) return;
        const [rawName, ...args] = body.split(/\s+/);
        const name = rawName.toLowerCase();
        const cmd = commands.get(name);
        if (!cmd) return;
        if (cmd.ownerOnly && !isOwnerMessage(msg, sock)) {
            await reply(sock, msg.key.remoteJid, '_This command is for the session owner only._', msg);
            return;
        }
        if (cmd.groupOnly && !isGroup(msg.key.remoteJid)) {
            await reply(sock, msg.key.remoteJid, '_This command only works in groups._', msg);
            return;
        }
        const ctx = { sock, msg, jid: msg.key.remoteJid, args, body };
        await cmd.handler(ctx);
    } catch (err) {
        log('Message handler error:', err?.message || err);
        try { await reply(sock, msg.key.remoteJid, `_Error:_ ${err?.message || err}`, msg); } catch (_) {}
    }
}

let connectAttempts = 0;

async function startBot() {
    const pairNumber = (process.env.PAIR_NUMBER || '').replace(/\D/g, '');
    const usePairing = !!pairNumber;
    if (!usePairing) {
        const hasSession = loadSessionFromEnv();
        if (!hasSession) {
            log(`No SESSION_ID detected. ${BOT_NAME} will start in QR-pair mode — scan the QR printed below with WhatsApp > Linked Devices.`);
        }
    }
    const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR);
    const { version } = await fetchLatestBaileysVersion();
    const logger = pino({ level: 'silent' });

    const sock = makeWASocket({
        version,
        logger,
        printQRInTerminal: false,
        browser: usePairing ? Browsers.ubuntu('Chrome') : Browsers.macOS('Safari'),
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, logger),
        },
        generateHighQualityLinkPreview: true,
        markOnlineOnConnect: false,
    });

    sock.ev.on('creds.update', saveCreds);

    if (usePairing && !sock.authState.creds.registered) {
        setTimeout(async () => {
            try {
                const code = await sock.requestPairingCode(pairNumber);
                const pretty = code?.match(/.{1,4}/g)?.join('-') || code;
                log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
                log(`📲  PAIR CODE for +${pairNumber}: ${pretty}`);
                log('   Open WhatsApp → Linked devices → Link with phone number');
                log('   Enter the code above. It expires in ~60 seconds.');
                log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
            } catch (e) {
                log('Failed to request pair code:', e?.message || e);
            }
        }, 3000);
    }

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
            log('Scan this QR to pair:');
            qrcode.generate(qr, { small: true });
        }
        if (connection === 'open') {
            connectAttempts = 0;
            log(`✅ ${BOT_NAME} connected as ${sock.user?.id}`);
        }
        if (connection === 'close') {
            const reason = new Boom(lastDisconnect?.error)?.output?.statusCode;
            const shouldReconnect = reason !== DisconnectReason.loggedOut;
            log(`Connection closed (code ${reason}). Reconnect: ${shouldReconnect}`);
            if (shouldReconnect) {
                connectAttempts++;
                let delay;
                if (reason === DisconnectReason.connectionReplaced || reason === 440) {
                    delay = Math.min(120_000, 20_000 * connectAttempts);
                    log(`Another client took the session. Waiting ${delay/1000}s before reclaiming...`);
                } else {
                    delay = Math.min(60_000, 2_000 * connectAttempts);
                }
                setTimeout(() => startBot().catch((e) => log('Restart failed:', e?.message || e)), delay);
            } else {
                log('Logged out. Provide a new SESSION_ID and restart.');
            }
        }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;
        for (const msg of messages) {
            const wasRevoke = await handleAntiDelete(sock, msg);
            if (wasRevoke) continue;
            cacheMessage(msg);
            await handleAutoActions(sock, msg);
            await handleMessage(sock, msg);
        }
    });

    return sock;
}

process.on('uncaughtException', (e) => log('uncaughtException:', e?.message || e));
process.on('unhandledRejection', (e) => log('unhandledRejection:', e?.message || e));

log(`Booting ${BOT_NAME}... ${commands.size} commands across ${categoryOrder.length} categories.`);
startBot().catch((e) => {
    log('Fatal startup error:', e?.message || e);
    process.exit(1);
});
