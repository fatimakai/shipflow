/**
 * The guest flag is switched on, but the profile is the standard one. Guest
 * sessions must still not exist: the flag is honoured only in public-demo.
 */
process.env.DEPLOYMENT_PROFILE = 'standard';
process.env.DEMO_GUEST_ENABLED = 'true';
