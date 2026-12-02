import {EXAM_CREATOR_JOIN_SQL, EXAM_CREATOR_NAME_SQL} from './exam-creator-identity.js';
// One bounded page for management tables. Filters are applied before LIMIT/OFFSET.
// Do not accept caller-provided tenant IDs or role-based SQL clauses.
export function parseManagementPage(url) {
  const p = new URL(url, 'https://local.invalid').searchParams;
  const integer = (name, fallback, max) => {
    const raw = p.get(name);
    if (raw === null) return fallback;
    if (!/^\d+$/.test(raw)) throw new Error('Invalid '+name);
    return Math.min(max, Math.max(1, Number(raw)));
  };
  return {page:integer('page',1,100000),limit:integer('limit',50,100),
    search:(p.get('search')||'').trim().slice(0,120),
    audience:(p.get('audience')||'').trim().slice(0,100),
    unit:(p.get('unit')||'').trim().slice(0,160),
    className:(p.get('class')||'').trim().slice(0,80),
    exam:(p.get('exam')||'').trim().slice(0,180),
    teacher:(p.get('teacher')||'').trim().slice(0,100),
    sort:(p.get('sort')||'rank').trim().slice(0,32),
    direction:p.get('direction')==='desc'?'DESC':'ASC'};
}
export function accountsPageQuery(page) {
  const conditions=[],args=[];
  const eq=(column,value)=>{if(value){conditions.push('LOWER(TRIM('+column+')) = LOWER(TRIM(?))');args.push(value);}};
  eq('u.target_audience',page.audience);eq('u.donvi',page.unit);eq('u.lop',page.className);
  if(page.search){
    const cols=['a.id','a.user_id','a.username','u.full_name','u.phone_number','u.donvi','u.lop','u.target_audience','u.occupation'];
    conditions.push('('+cols.map(c=>'COALESCE('+c+",'') ILIKE ?").join(' OR ')+')');
    args.push(...cols.map(()=>'%'+page.search.replace(/[\\%_]/g,c=>'\\'+c)+'%'));
  }
  const where=conditions.length?' WHERE '+conditions.join(' AND '):'';
  const from=' FROM accounts a LEFT JOIN users u ON u.id=COALESCE(a.user_id,a.id)';
  const projection='a.id,a.user_id,a.username,a.role,a.is_active,a.expiry_date,a.created_at,u.full_name,u.phone_number,u.donvi,u.lop,u.target_audience,u.occupation';
  const audiencePriority="CASE WHEN LOWER(TRIM(COALESCE(a.role,'')))='admin' OR LOWER(TRIM(COALESCE(u.target_audience,''))) IN ('quản trị viên','admin') THEN 0 WHEN LOWER(TRIM(COALESCE(u.target_audience,''))) IN ('giáo viên','teacher') OR LOWER(TRIM(COALESCE(a.role,''))) IN ('teacher','giáo viên') THEN 1 WHEN LOWER(TRIM(COALESCE(u.target_audience,''))) IN ('học sinh','student') THEN 2 ELSE 3 END";
  return {countSQL:'SELECT COUNT(*) AS total'+from+where,countArgs:args,
    rowsSQL:'SELECT '+projection+from+where+' ORDER BY '+audiencePriority+',a.created_at DESC,a.id DESC LIMIT ? OFFSET ?',
    rowsArgs:[...args,page.limit,(page.page-1)*page.limit]};
}
export function resultsPageQuery(page, actor) {
  if(!actor?.id) throw new Error('Login required');
  const isAdmin=String(actor.role||'').toLowerCase()==='admin';
  const predicates=["COALESCE(r.grading_status, 'FINAL') NOT IN ('IN_PROGRESS','ABANDONED')"],args=[];
  if(!isAdmin){
    // Results AND their exam names must belong to this authenticated teacher.
    // Class assignments never grant access to another teacher's exam/result.
    // An immutable exam ID must match its exact creator; names can collide.
    const role=String(actor.role||'').trim().toLowerCase();
    if(role!=='teacher'&&role!=='giáo viên')throw new Error('Teacher login required');
    const accountId=String(actor.id||'').trim(),profileId=String(actor.user_id||'').trim()||accountId;
    if(!accountId)throw new Error('Teacher account ID required');
    predicates.push('EXISTS (SELECT 1 FROM exam_configs ec WHERE ec.id=r.exam_id AND ec.creator_id IN (?,?))');
    args.push(accountId,profileId);
  }
  if(page.exam){predicates.push('r.exam_name=?');args.push(page.exam);}
  if(page.unit){predicates.push('LOWER(TRIM(COALESCE(r.don_vi,\'\')))=LOWER(TRIM(?))');args.push(page.unit);}
  if(page.className){predicates.push('LOWER(TRIM(COALESCE(NULLIF(r.lop,\'\'),r.student_class,\'\')))=LOWER(TRIM(?))');args.push(page.className);}
  if(page.teacher && isAdmin){predicates.push('EXISTS (SELECT 1 FROM exam_configs ec WHERE ec.id=r.exam_id AND (ec.creator_id=? OR ec.creator_id IN (SELECT a.user_id FROM accounts a WHERE a.id=?) OR ec.creator_id IN (SELECT a.id FROM accounts a WHERE a.user_id=?)))');args.push(page.teacher,page.teacher,page.teacher);}
  if(page.search){const cols=['r.student_name','r.student_class','r.exam_name','r.don_vi','r.lop','r.loai_thi_sinh'];
    predicates.push('('+cols.map(c=>'COALESCE('+c+",'') ILIKE ?").join(' OR ')+')');
    args.push(...cols.map(()=>'%'+page.search.replace(/[\\%_]/g,c=>'\\'+c)+'%'));}
  const where=predicates.length?' WHERE '+predicates.join(' AND '):'';
  const from=' FROM results r';
  const projection='r.id,r.user_id,r.student_name,r.student_class,r.score,r.correct_count,r.total_questions,r.time_taken,r.exam_name,r.exam_id,r.created_at,r.loai_thi_sinh,r.cheat_warning_count,r.ai_grading_summary,r.lop,r.don_vi,(SELECT ec.creator_id FROM exam_configs ec WHERE ec.id=r.exam_id LIMIT 1) AS exam_creator_id, (SELECT '+EXAM_CREATOR_NAME_SQL+' FROM exam_configs ec '+EXAM_CREATOR_JOIN_SQL+' WHERE ec.id=r.exam_id LIMIT 1) AS exam_creator_name';
  const sortColumns={rank:'r.score DESC,r.time_taken ASC',score:'r.score',correctCount:'r.correct_count',
    timeTaken:'r.time_taken',cheatWarningCount:'r.cheat_warning_count',studentName:'r.student_name',loaiThiSinh:'r.loai_thi_sinh',
    lop:'r.lop',donvi:'r.don_vi',aiGrading:'r.ai_grading_summary',examName:'r.exam_name'};
  const selected=Object.hasOwn(sortColumns,page.sort)?page.sort:'rank';
  const order=selected==='rank'?(page.direction==='DESC'?'r.score ASC,r.time_taken DESC':'r.score DESC,r.time_taken ASC'):sortColumns[selected]+' '+page.direction;
  return {countSQL:'SELECT COUNT(*) AS total'+from+where,countArgs:args,
    rowsSQL:'SELECT '+projection+from+where+' ORDER BY '+order+',r.id DESC LIMIT ? OFFSET ?',
    rowsArgs:[...args,page.limit,(page.page-1)*page.limit]};
}

export async function resolveTeacherManagementScope(actor,readRows){
  if(String(actor?.role||'').toLowerCase()==='admin')return {...actor,assignedScopes:[]};
  const id=String(actor?.id||''),profile=String(actor?.user_id||id);
  if(!id)throw Error('Invalid authenticated teacher');
  const base={...actor,role:'teacher',assignedScopes:[]};
  // Never trust school or class claims supplied through a query parameter or stale JWT.
  const users=await readRows('SELECT donvi FROM users WHERE id = ? OR id = ? LIMIT 2',[profile,id]);
  const school=String((users||[]).find(x=>String(x?.donvi||'').trim())?.donvi||'').trim();
  if(!school)return base;
  const assignments=await readRows('SELECT class_name,donvi FROM teacher_classes WHERE teacher_id = ? OR teacher_id = ?',[id,profile]);
  const unique=new Map();
  for(const row of assignments||[]){
    const className=String(row?.class_name||'').trim(),unit=String(row?.donvi||'').trim();
    if(!className||!unit||unit.toLocaleLowerCase('vi')!==school.toLocaleLowerCase('vi'))continue;
    unique.set(className.toLocaleLowerCase('vi')+'|'+unit.toLocaleLowerCase('vi'),{className,unit});
  }
  return {...base,assignedScopes:[...unique.values()].slice(0,150)};
}
export function managementFacetQuery(baseQuery,column){
  if(!/^r\.(exam_name|lop|don_vi)$/.test(column))throw Error('Invalid facet column');
  const from=baseQuery.countSQL.slice('SELECT COUNT(*) AS total'.length);
  const condition='NULLIF(TRIM('+column+"),'') IS NOT NULL";
  return {sql:'SELECT DISTINCT NULLIF(TRIM('+column+"),'') AS value"+from+
    (from.includes(' WHERE ')?' AND ':' WHERE ')+condition+' ORDER BY value LIMIT 1000',
    args:baseQuery.countArgs};
}

/** Every exam title offered to a teacher comes from an owned exam ID, even
 * if no learner has submitted that exam yet. Never use the title as ownership. */
export function teacherOwnedExamNamesQuery(actor) {
  const role=String(actor?.role||'').trim().toLowerCase();
  const accountId=String(actor?.id||'').trim();
  if((role!=='teacher'&&role!=='giáo viên')||!accountId)
    throw new Error('Verified teacher required');
  const profileId=String(actor.user_id||'').trim()||accountId;
  return {
    sql: "SELECT DISTINCT TRIM(ec.name) AS name FROM exam_configs ec " +
      "WHERE ec.creator_id IN (?, ?) AND NULLIF(TRIM(ec.name), '') IS NOT NULL " +
      "ORDER BY name LIMIT 5000",
    args: [accountId,profileId]
  };
}

/** Exam titles with their latest creation/update timestamp, scoped to actor role. */
export function rankingExamRecencyQuery(actor) {
  const role=String(actor?.role||'').trim().toLowerCase();
  const isAdmin=role==='admin';
  const recencyExpr="MAX(COALESCE(NULLIF(TRIM(ec.created_at), ''), NULLIF(TRIM(ec.updated_at), ''), ''))";
  if (!isAdmin) {
    const accountId=String(actor?.id||'').trim();
    if((role!=='teacher'&&role!=='giáo viên')||!accountId)
      throw new Error('Verified teacher or admin required');
    const profileId=String(actor.user_id||'').trim()||accountId;
    return {
      sql: "SELECT TRIM(ec.name) AS name, " + recencyExpr + " AS created_at FROM exam_configs ec " +
        "WHERE ec.creator_id IN (?, ?) AND NULLIF(TRIM(ec.name), '') IS NOT NULL " +
        "GROUP BY TRIM(ec.name) ORDER BY " + recencyExpr + " DESC, TRIM(ec.name) ASC LIMIT 5000",
      args: [accountId,profileId]
    };
  }
  return {
    sql: "SELECT TRIM(ec.name) AS name, " + recencyExpr + " AS created_at FROM exam_configs ec " +
      "WHERE NULLIF(TRIM(ec.name), '') IS NOT NULL " +
      "GROUP BY TRIM(ec.name) ORDER BY " + recencyExpr + " DESC, TRIM(ec.name) ASC LIMIT 5000",
    args: []
  };
}

/** Small, role-scoped filter metadata; never return full account/result records. */
export function resultsFacetQuery(actor) {
  const p={page:1,limit:50,search:'',exam:'',unit:'',className:'',teacher:'',sort:'rank',direction:'ASC'};
  const scoped=resultsPageQuery(p,actor);
  const suffix=scoped.countSQL.slice('SELECT COUNT(*) AS total'.length);
  return {sql:'SELECT r.exam_name AS exam, r.lop AS class_name, r.don_vi AS unit, MAX(r.created_at) AS latest_result_at'+suffix+
    " GROUP BY r.exam_name, r.lop, r.don_vi ORDER BY COALESCE(MAX(r.created_at), '') DESC, 1, 2, 3 LIMIT 5000",args:scoped.countArgs};
}
export function accountsFacetQueries() {
  const base=' FROM accounts a LEFT JOIN users u ON u.id=COALESCE(a.user_id,a.id)';
  const cols=['u.target_audience','u.donvi','u.lop'];
  return cols.map(col=> 'SELECT DISTINCT NULLIF(TRIM('+col+"),'') AS value"+base+
    ' WHERE NULLIF(TRIM('+col+"),'') IS NOT NULL ORDER BY value LIMIT 2000");
}
