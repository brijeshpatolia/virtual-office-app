import { config } from 'zod'

// zod tries `new Function` to make its parsers faster. The content security policy forbids that (and reports each try),
// so tell it not to. main.tsx imports this first: zod reads the setting when a schema is created.
config({ jitless: true })
