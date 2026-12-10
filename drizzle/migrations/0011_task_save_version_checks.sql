CREATE OR REPLACE FUNCTION public.touch_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  -- Strictly increasing per row, so the value can serve as the row's version.
  NEW.updated_at = greatest(clock_timestamp(), OLD.updated_at + interval '1 microsecond');
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.apply_task_changes(p jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  uid uuid := auth.uid();
  ex jsonb;
  x jsonb;
  tbl text;
  rid uuid;
  par uuid;
  v text;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;

  -- Legacy request (no "expect"): unchanged behaviour.
  IF NOT (p ? 'expect') THEN
    INSERT INTO task_groups (id, user_id, title, position)
    SELECT (x1->>'id')::uuid, uid, x1->>'title', (x1->>'position')::int
    FROM jsonb_array_elements(coalesce(p->'groups','[]'::jsonb)) x1
    ON CONFLICT (id) DO UPDATE SET title = excluded.title, position = excluded.position, updated_at = now();

    INSERT INTO task_lists (id, user_id, group_id, title, position)
    SELECT (x1->>'id')::uuid, uid,
      CASE WHEN EXISTS (SELECT 1 FROM task_groups g WHERE g.id = (x1->>'group_id')::uuid AND g.user_id = uid)
        THEN (x1->>'group_id')::uuid END,
      x1->>'title', (x1->>'position')::int
    FROM jsonb_array_elements(coalesce(p->'lists','[]'::jsonb)) x1
    ON CONFLICT (id) DO UPDATE SET group_id = excluded.group_id, title = excluded.title, position = excluded.position, updated_at = now();

    INSERT INTO subtasks (id, user_id, list_id, title, done, position, due_date, start_date, start_time, duration_min)
    SELECT (x1->>'id')::uuid, uid, (x1->>'list_id')::uuid, x1->>'title', (x1->>'done')::boolean, (x1->>'position')::int,
      (x1->>'due_date')::date, (x1->>'start_date')::date, (x1->>'start_time')::time, (x1->>'duration_min')::int
    FROM jsonb_array_elements(coalesce(p->'subtasks','[]'::jsonb)) x1
    WHERE EXISTS (SELECT 1 FROM task_lists l WHERE l.id = (x1->>'list_id')::uuid AND l.user_id = uid)
    ON CONFLICT (id) DO UPDATE SET list_id = excluded.list_id, title = excluded.title, done = excluded.done,
      position = excluded.position, due_date = excluded.due_date, start_date = excluded.start_date,
      start_time = excluded.start_time, duration_min = excluded.duration_min, updated_at = now();

    DELETE FROM subtasks WHERE user_id = uid AND id IN (SELECT jsonb_array_elements_text(coalesce(p->'delete_subtasks','[]'::jsonb))::uuid);
    DELETE FROM task_lists WHERE user_id = uid AND id IN (SELECT jsonb_array_elements_text(coalesce(p->'delete_lists','[]'::jsonb))::uuid);
    DELETE FROM task_groups WHERE user_id = uid AND id IN (SELECT jsonb_array_elements_text(coalesce(p->'delete_groups','[]'::jsonb))::uuid);
    RETURN;
  END IF;

  -- Checked batch: every row carries the version (updated_at text) the client last read, or null for "does not exist".
  -- Any mismatch raises TC001, which rolls back the whole batch.
  ex := CASE WHEN jsonb_typeof(p->'expect') = 'object' THEN p->'expect' ELSE '{}'::jsonb END;
  PERFORM pg_advisory_xact_lock(hashtextextended('tasks:' || uid::text, 0));

  -- 1. Every upserted or deleted row must have an expectation.
  FOR tbl, rid IN
    SELECT 'groups', (e->>'id')::uuid FROM jsonb_array_elements(coalesce(p->'groups','[]'::jsonb)) e
    UNION ALL SELECT 'lists', (e->>'id')::uuid FROM jsonb_array_elements(coalesce(p->'lists','[]'::jsonb)) e
    UNION ALL SELECT 'subtasks', (e->>'id')::uuid FROM jsonb_array_elements(coalesce(p->'subtasks','[]'::jsonb)) e
    UNION ALL SELECT 'groups', t::uuid FROM jsonb_array_elements_text(coalesce(p->'delete_groups','[]'::jsonb)) t
    UNION ALL SELECT 'lists', t::uuid FROM jsonb_array_elements_text(coalesce(p->'delete_lists','[]'::jsonb)) t
    UNION ALL SELECT 'subtasks', t::uuid FROM jsonb_array_elements_text(coalesce(p->'delete_subtasks','[]'::jsonb)) t
  LOOP
    IF NOT coalesce((ex->tbl) ? rid::text, false) THEN
      RAISE EXCEPTION 'task_conflict: % % (no expected version)', tbl, rid USING ERRCODE = 'TC001';
    END IF;
  END LOOP;

  -- 2. Groups.
  FOR x IN SELECT * FROM jsonb_array_elements(coalesce(p->'groups','[]'::jsonb)) LOOP
    rid := (x->>'id')::uuid; v := ex->'groups'->>rid::text;
    IF v IS NULL THEN
      BEGIN
        INSERT INTO task_groups (id, user_id, title, position) VALUES (rid, uid, x->>'title', (x->>'position')::int);
      EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'task_conflict: groups % (already exists)', rid USING ERRCODE = 'TC001';
      END;
    ELSE
      UPDATE task_groups SET title = x->>'title', position = (x->>'position')::int
      WHERE id = rid AND user_id = uid AND updated_at = v::timestamptz;
      IF NOT FOUND THEN RAISE EXCEPTION 'task_conflict: groups % (changed or deleted)', rid USING ERRCODE = 'TC001'; END IF;
    END IF;
  END LOOP;

  -- 3. Tasks; a named group must exist for this user (checked before the write).
  FOR x IN SELECT * FROM jsonb_array_elements(coalesce(p->'lists','[]'::jsonb)) LOOP
    rid := (x->>'id')::uuid; v := ex->'lists'->>rid::text; par := (x->>'group_id')::uuid;
    IF par IS NOT NULL AND NOT EXISTS (SELECT 1 FROM task_groups g WHERE g.id = par AND g.user_id = uid) THEN
      RAISE EXCEPTION 'task_conflict: lists % (group % is missing)', rid, par USING ERRCODE = 'TC001';
    END IF;
    IF v IS NULL THEN
      BEGIN
        INSERT INTO task_lists (id, user_id, group_id, title, position) VALUES (rid, uid, par, x->>'title', (x->>'position')::int);
      EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'task_conflict: lists % (already exists)', rid USING ERRCODE = 'TC001';
      END;
    ELSE
      UPDATE task_lists SET group_id = par, title = x->>'title', position = (x->>'position')::int
      WHERE id = rid AND user_id = uid AND updated_at = v::timestamptz;
      IF NOT FOUND THEN RAISE EXCEPTION 'task_conflict: lists % (changed or deleted)', rid USING ERRCODE = 'TC001'; END IF;
    END IF;
  END LOOP;

  -- 4. Subtasks; the task must exist for this user (checked before the write).
  FOR x IN SELECT * FROM jsonb_array_elements(coalesce(p->'subtasks','[]'::jsonb)) LOOP
    rid := (x->>'id')::uuid; v := ex->'subtasks'->>rid::text; par := (x->>'list_id')::uuid;
    IF par IS NULL OR NOT EXISTS (SELECT 1 FROM task_lists l WHERE l.id = par AND l.user_id = uid) THEN
      RAISE EXCEPTION 'task_conflict: subtasks % (task % is missing)', rid, par USING ERRCODE = 'TC001';
    END IF;
    IF v IS NULL THEN
      BEGIN
        INSERT INTO subtasks (id, user_id, list_id, title, done, position, due_date, start_date, start_time, duration_min)
        VALUES (rid, uid, par, x->>'title', (x->>'done')::boolean, (x->>'position')::int,
          (x->>'due_date')::date, (x->>'start_date')::date, (x->>'start_time')::time, (x->>'duration_min')::int);
      EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'task_conflict: subtasks % (already exists)', rid USING ERRCODE = 'TC001';
      END;
    ELSE
      UPDATE subtasks SET list_id = par, title = x->>'title', done = (x->>'done')::boolean, position = (x->>'position')::int,
        due_date = (x->>'due_date')::date, start_date = (x->>'start_date')::date, start_time = (x->>'start_time')::time,
        duration_min = (x->>'duration_min')::int
      WHERE id = rid AND user_id = uid AND updated_at = v::timestamptz;
      IF NOT FOUND THEN RAISE EXCEPTION 'task_conflict: subtasks % (changed or deleted)', rid USING ERRCODE = 'TC001'; END IF;
    END IF;
  END LOOP;

  -- 5. Deletes, children first. An already absent row is fine; a changed row is a conflict.
  FOR rid IN SELECT t::uuid FROM jsonb_array_elements_text(coalesce(p->'delete_subtasks','[]'::jsonb)) t LOOP
    v := ex->'subtasks'->>rid::text;
    IF v IS NOT NULL THEN
      DELETE FROM subtasks WHERE id = rid AND user_id = uid AND updated_at = v::timestamptz;
    END IF;
    IF EXISTS (SELECT 1 FROM subtasks WHERE id = rid AND user_id = uid) THEN
      RAISE EXCEPTION 'task_conflict: subtasks % (changed before delete)', rid USING ERRCODE = 'TC001';
    END IF;
  END LOOP;

  FOR rid IN SELECT t::uuid FROM jsonb_array_elements_text(coalesce(p->'delete_lists','[]'::jsonb)) t LOOP
    v := ex->'lists'->>rid::text;
    -- Checked before the delete, because the foreign key would silently cascade.
    IF EXISTS (SELECT 1 FROM subtasks s WHERE s.list_id = rid AND s.user_id = uid) THEN
      RAISE EXCEPTION 'task_conflict: lists % (has subtasks not in this save)', rid USING ERRCODE = 'TC001';
    END IF;
    IF v IS NOT NULL THEN
      DELETE FROM task_lists WHERE id = rid AND user_id = uid AND updated_at = v::timestamptz;
    END IF;
    IF EXISTS (SELECT 1 FROM task_lists WHERE id = rid AND user_id = uid) THEN
      RAISE EXCEPTION 'task_conflict: lists % (changed before delete)', rid USING ERRCODE = 'TC001';
    END IF;
  END LOOP;

  FOR rid IN SELECT t::uuid FROM jsonb_array_elements_text(coalesce(p->'delete_groups','[]'::jsonb)) t LOOP
    v := ex->'groups'->>rid::text;
    -- Checked before the delete, because the foreign key would silently ungroup.
    IF EXISTS (SELECT 1 FROM task_lists l WHERE l.group_id = rid AND l.user_id = uid) THEN
      RAISE EXCEPTION 'task_conflict: groups % (has tasks not in this save)', rid USING ERRCODE = 'TC001';
    END IF;
    IF v IS NOT NULL THEN
      DELETE FROM task_groups WHERE id = rid AND user_id = uid AND updated_at = v::timestamptz;
    END IF;
    IF EXISTS (SELECT 1 FROM task_groups WHERE id = rid AND user_id = uid) THEN
      RAISE EXCEPTION 'task_conflict: groups % (changed before delete)', rid USING ERRCODE = 'TC001';
    END IF;
  END LOOP;
END $function$;