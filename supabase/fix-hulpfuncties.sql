-- TaskForce: hulpfuncties afschermen (los te draaien na beveiliging.sql)
revoke execute on function public.tf_hash(text), public.tf_new_key(), public.tf_list(text) from public, anon, authenticated;
