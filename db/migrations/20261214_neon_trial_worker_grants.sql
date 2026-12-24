-- The Neon agenda worker connects through the existing CloudentFlow API role.
grant execute on function public.instagram_trial_block_reason(text, timestamptz) to cloudent_core_api;
grant execute on function public.instagram_calendar_captions_paused(uuid) to cloudent_core_api;
