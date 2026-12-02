import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { convertSqliteToPostgres } from '../src/neon-adapter.ts';
import { parseRankingTimestampMs, sortRankingExamNamesNewestFirst } from '../src/ranking-exam-order.js';
import { rankingExamRecencyQuery, resultsFacetQuery } from '../src/management-page-queries.js';

test('parseRankingTimestampMs parses ISO-8601, SQLite UTC, date-only, and invalid values safely', () => {
    assert.equal(parseRankingTimestampMs('2026-12-01T10:30:00.000Z'), Date.parse('2026-12-01T10:30:00.000Z'));
    assert.equal(parseRankingTimestampMs('2026-12-01 10:30:00'), Date.parse('2026-12-01T10:30:00Z'));
    assert.equal(parseRankingTimestampMs('2026-11-15'), Date.UTC(2026, 10, 15));
    assert.equal(parseRankingTimestampMs(1700000000000), 1700000000000);
    assert.equal(parseRankingTimestampMs(''), null);
    assert.equal(parseRankingTimestampMs(null), null);
    assert.equal(parseRankingTimestampMs('not-a-date'), null);
});

test('sortRankingExamNamesNewestFirst orders by newest exam created_at first regardless of alphabet', () => {
    const input = ['Đề A (cũ nhất)', 'Đề Z (mới nhất)', 'Đề M (giữa)'];
    const sorted = sortRankingExamNamesNewestFirst({
        names: input,
        examCreatedAt: {
            'Đề A (cũ nhất)': '2026-09-01T07:00:00.000Z',
            'Đề M (giữa)': '2026-10-15T07:00:00.000Z',
            'Đề Z (mới nhất)': '2026-12-01T07:00:00.000Z'
        },
        facetRows: [
            // Older exam received a newer student submission; exam recency still wins.
            { exam: 'Đề A (cũ nhất)', latest_result_at: '2026-12-02T09:00:00.000Z' },
            { exam: 'Đề M (giữa)', latest_result_at: '2026-10-16T09:00:00.000Z' },
            { exam: 'Đề Z (mới nhất)', latest_result_at: '2026-12-01T08:00:00.000Z' }
        ]
    });
    assert.deepEqual(sorted, ['Đề Z (mới nhất)', 'Đề M (giữa)', 'Đề A (cũ nhất)']);
    // Does not mutate caller array
    assert.deepEqual(input, ['Đề A (cũ nhất)', 'Đề Z (mới nhất)', 'Đề M (giữa)']);
});

test('sortRankingExamNamesNewestFirst falls back to latest_result_at for orphan/legacy exams and puts undated last', () => {
    const sorted = sortRankingExamNamesNewestFirst({
        names: ['Đề không ngày B', 'Đề đã xóa (có bài mới)', 'Đề có ngày tạo', 'Đề không ngày A', 'Đề có ngày tạo'],
        examCreatedAt: {
            'Đề có ngày tạo': '2026-11-10T08:00:00.000Z'
        },
        facetRows: [
            { exam: 'Đề đã xóa (có bài mới)', latest_result_at: '2026-11-20T08:00:00.000Z' }
        ]
    });
    assert.deepEqual(sorted, [
        'Đề đã xóa (có bài mới)',
        'Đề có ngày tạo',
        'Đề không ngày A',
        'Đề không ngày B'
    ]);
});

test('rankingExamRecencyQuery and resultsFacetQuery order newest exams first while enforcing teacher ownership', async () => {
    const db = new PGlite();
    try {
        await db.exec([
            'CREATE TABLE exam_configs(id text PRIMARY KEY, name text, creator_id text, created_at text, updated_at text);',
            "CREATE TABLE results(id text PRIMARY KEY, exam_id text, exam_name text, lop text, don_vi text, created_at text, grading_status text DEFAULT 'FINAL');",
            "INSERT INTO exam_configs VALUES " +
                "('ex-1', 'Đề A cũ', 'acc-1', '2026-09-01T08:00:00Z', '2026-09-01T08:00:00Z')," +
                "('ex-2', 'Đề B mới nhất của GV1', 'prof-1', '2026-12-01T08:00:00Z', '2026-12-01T08:00:00Z')," +
                "('ex-3', 'Đề C dùng updated_at', 'acc-1', '', '2026-11-15T08:00:00Z')," +
                "('ex-4', 'Đề của GV2 mới hơn', 'acc-2', '2026-12-05T08:00:00Z', '2026-12-05T08:00:00Z');",
            "INSERT INTO results(id, exam_id, exam_name, lop, don_vi, created_at) VALUES " +
                "('r-1', 'ex-1', 'Đề A cũ', '12A', 'THPT A', '2026-09-02T09:00:00Z')," +
                "('r-2', 'ex-2', 'Đề B mới nhất của GV1', '12A', 'THPT A', '2026-12-01T09:00:00Z')," +
                "('r-3', 'ex-4', 'Đề của GV2 mới hơn', '12B', 'THPT A', '2026-12-05T09:00:00Z');"
        ].join('\n'));
        const query = (sql, args = []) => db.query(convertSqliteToPostgres(sql), args);

        const teacher = { id: 'acc-1', user_id: 'prof-1', role: 'teacher' };
        const admin = { id: 'admin-1', role: 'admin' };

        const teacherRecency = rankingExamRecencyQuery(teacher);
        const teacherRows = (await query(teacherRecency.sql, teacherRecency.args)).rows;
        assert.deepEqual(
            teacherRows.map(r => r.name),
            ['Đề B mới nhất của GV1', 'Đề C dùng updated_at', 'Đề A cũ']
        );
        assert.ok(!teacherRows.some(r => r.name === 'Đề của GV2 mới hơn'));

        const adminRecency = rankingExamRecencyQuery(admin);
        const adminRows = (await query(adminRecency.sql, adminRecency.args)).rows;
        assert.deepEqual(
            adminRows.map(r => r.name),
            ['Đề của GV2 mới hơn', 'Đề B mới nhất của GV1', 'Đề C dùng updated_at', 'Đề A cũ']
        );

        const facetQ = resultsFacetQuery(admin);
        const facetRows = (await query(facetQ.sql, facetQ.args)).rows;
        assert.equal(facetRows[0].exam, 'Đề của GV2 mới hơn');
        assert.equal(facetRows[0].latest_result_at, '2026-12-05T09:00:00Z');

        assert.throws(() => rankingExamRecencyQuery({ id: 'stu-1', role: 'student' }), /Verified teacher or admin required/);
    } finally {
        await db.close();
    }
});

test('Express, Cloudflare, and frontend all wire newest-first ranking exam ordering', () => {
    const cloud = readFileSync('functions/api/results-page.ts', 'utf8');
    const express = readFileSync('server.ts', 'utf8');
    const main = readFileSync('src/main.js', 'utf8');

    assert.match(cloud, /rankingExamRecencyQuery\(verified\)/);
    assert.match(express, /rankingExamRecencyQuery\(verified\)/);
    assert.match(main, /import\s*\{\s*sortRankingExamNamesNewestFirst\s*\}\s*from\s*'\.\/ranking-exam-order\.js'/);
    const fnSlice = main.slice(main.indexOf('function populateRankingExamFilter()'), main.indexOf('let rankingUnitSelectionInitialized'));
    assert.match(fnSlice, /sortRankingExamNamesNewestFirst/);
    assert.doesNotMatch(fnSlice, /\.sort\(\(a,b\)=>a\.localeCompare\(b,'vi'\)\)/);
});
