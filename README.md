[![Mutation testing badge](https://img.shields.io/endpoint?url=https%3A%2F%2Fbadge-api.stryker-mutator.io%2Fgithub.com%2Fhughescr%2Fshared-logger%2Fdevelop)](https://dashboard.stryker-mutator.io/reports/github.com/hughescr/shared-logger/develop)

Shared logger infrastructure
----------------------------

I had a need for an easy-to-use logger across my various NodeJS projects.  This is it.  If you like it, feel free also to use it.  When I make releases, I push them to npm @hughescr/logger and that is probably the best/safest way to consume this package.  The `develop` branch and other github stuff might break compatibility at any time.  `master` is for releases and is what will be on npm at any given point in time, tagged with release numbers.

## Installation

Install the package via npm:

```bash
npm install @hughescr/logger
```

Or with bun:

```bash
bun add @hughescr/logger
```

## Basic usage

```ts
import { logger } from '@hughescr/logger';

logger.info('starting up');
logger.info('user logged in', { userId: 123 }); // … user logged in {"userId":123}
```

## Errors

An error is printed with its name, its `code` and its numeric `status` or `statusCode`, wherever it is in the arguments:

```ts
logger.error('Sync failed', error);
logger.error('Sync failed', { error });
logger.error({ error }, 'Sync failed');
// all three: … Sync failed {"error":{"name":"Error","code":"ECONNRESET"}}
logger.error(error);
// … {"name":"Error","code":"ECONNRESET"}
```

An object before the text moves behind it only if one of the arguments is or holds an error, and if nothing would be lost.

An error also prints what `JSON.stringify()` shows of it: its own fields, or the result of its `toJSON()`. An `AggregateError` lists the name, `code` and numeric status of at most ten of its errors. If the `cause` of an error is also an error, the log shows the name, `code` and numeric status of that cause, and of its own cause, but not their messages:

```ts
logger.error('Sync failed', error); // from a fetch() that could not connect
// … Sync failed {"error":{"name":"TypeError","cause":{"name":"Error","code":"ECONNREFUSED"}}}
```

A cycle, a getter that throws and a `BigInt` do not hide an error next to them. After the first of these, a log call prints at most 1,000 more objects.

### Strict form: hide the text of other software

The message or a field of an error can hold private data, such as a response body. One call, before the first log line, turns on the strict form and names the error classes whose messages your application writes itself:

```ts
import { logger, setTrustedErrorClasses } from '@hughescr/logger';

setTrustedErrorClasses([MyAppError]); // [] trusts none, [Error] trusts all

logger.error('Sync failed', new MyAppError('No calendar chosen'));
// … Sync failed {"error":{"name":"MyAppError","message":"No calendar chosen"}}
logger.error('Sync failed', new TypeError('text of other software'));
// … Sync failed {"error":{"name":"TypeError"}}
```

- An error of a named class also shows its message (at most 1,000 characters) and its own fields, but never its stack. An error in one of these fields, and an error that is the `cause` of another, follow the same rules.
- Subclasses are trusted too, on purpose: name one base class for all errors of your application.
- Any other error shows only its name, `code` and numeric status, and its cause.
- Transports that you add, child loggers, `logger.log()` and `logger.write()` get the same reduced data. A log line without an error does not change.
- The logger cannot recognise private text in a string. Pass the error, not `error.message` or `error.stack`.
- Winston's own handler for uncaught exceptions (`logger.exceptions.handle()`) puts the message and stack in the text, and the strict form does not change that.

`resetTrustedErrorClasses()` goes back to the first form.

### Express middleware

```ts
import express from 'express';
import { middleware } from '@hughescr/logger';

const app = express();
app.use(middleware);
```

## Intercepting console

```ts
import { logger } from '@hughescr/logger';

logger.interceptConsole();
console.log('captured');
logger.restoreConsole();
```

## Contributing

Interested in contributing? See [CONTRIBUTING.md](https://github.com/hughescr/shared-logger/blob/main/CONTRIBUTING.md) for development setup, testing guidelines, and our git-flow branching model.

## License

This project is licensed under the Apache License 2.0 - see [LICENSE.md](LICENSE.md) for details.
