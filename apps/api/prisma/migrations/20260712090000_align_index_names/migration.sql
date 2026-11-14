DO $$
DECLARE
  index_pair RECORD;
  actual_index REGCLASS;
  expected_index REGCLASS;
BEGIN
  FOR index_pair IN
    SELECT *
    FROM (
      VALUES
        (
          'capture_records_tenantId_sourceType_dedupNamespace_dedupKeyHash',
          'capture_records_tenantId_sourceType_dedupNamespace_dedupKey_key'
        ),
        (
          'proc_demand_award_operations_tenantId_actorUserId_operationKeyH',
          'proc_demand_award_operations_tenantId_actorUserId_operation_key'
        )
    ) AS pairs(actual_name, expected_name)
  LOOP
    actual_index := to_regclass(format('%I.%I', 'public', index_pair.actual_name));
    expected_index := to_regclass(format('%I.%I', 'public', index_pair.expected_name));

    IF actual_index IS NOT NULL AND expected_index IS NOT NULL THEN
      RAISE EXCEPTION
        'index-name alignment is ambiguous: both % and % exist',
        index_pair.actual_name,
        index_pair.expected_name
        USING ERRCODE = '55000';
    ELSIF actual_index IS NOT NULL THEN
      EXECUTE format(
        'ALTER INDEX %I.%I RENAME TO %I',
        'public',
        index_pair.actual_name,
        index_pair.expected_name
      );
    ELSIF expected_index IS NULL THEN
      RAISE EXCEPTION
        'index-name alignment cannot continue: neither % nor % exists',
        index_pair.actual_name,
        index_pair.expected_name
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END;
$$;
