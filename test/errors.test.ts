import { describe, it, expect, afterEach, beforeAll, jest, spyOn } from 'bun:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import type { WriteStream } from 'node:tty';
import { inspect } from 'node:util';
import _ from 'lodash';
import winston from 'winston';
import * as loggers from '../src/index.ts';

type AnyLog = (...args: unknown[]) => unknown;
const log = loggers.logger as unknown as Record<'info' | 'error' | 'log' | 'json' | 'noprefix', AnyLog>;

/** Text that must never reach the log unless the application trusts the class of the error. */
const SECRET = 'SECRET';

/** Run a log call and return what it prints, without the timestamp and the last newline. */
function printed(call: () => unknown): string {
    const lines: string[] = [];
    const streams = console as unknown as { _stdout: WriteStream, _stderr: WriteStream };
    const capture = (chunk: unknown): boolean => {
        lines.push(String(chunk));
        return true;
    };
    spyOn(streams._stdout, 'write').mockImplementation(capture);
    spyOn(streams._stderr, 'write').mockImplementation(capture);
    call();
    jest.restoreAllMocks();
    return _.trimEnd(_.replace(lines.join(''), /^\[\d{4}-[^\]]*\] /, ''), '\n');
}

/** The JSON at the end of a printed line, as a log reader sees it. */
function jsonOf(line: string): Record<string, unknown> {
    return JSON.parse(line.slice(line.indexOf('{'))) as Record<string, unknown>;
}

const plainError = (): Error => new Error(SECRET);
const systemError = (): Error => _.assign(new Error(SECRET), { code: 'ENOENT', errno: -2 });

const OWN_CONTEXT = { id: 7 };

class OwnError extends Error {
    override name = 'OwnError';
    code = 'OWN';
    constructor(message: string, public context: Record<string, unknown> = OWN_CONTEXT, options?: ErrorOptions) {
        super(message, options);
    }
}

class OwnChildError extends OwnError {
    override name = 'OwnChildError';
}

/** An error like the ones of HTTP libraries: private data in fields and in toJSON(). */
class HttpError extends Error {
    override name = 'HttpError';
    status = 404;
    url = `https://${SECRET}/`;
    response = { body: SECRET };
    toJSON(): unknown {
        return { message: this.message, url: this.url };
    }
}

class JsonError extends Error {
    constructor(private readonly result: () => unknown) {
        super(SECRET);
    }

    toJSON(): unknown {
        return this.result();
    }
}

const throwing = (): never => {
    throw new Error('getter');
};

const cyclic = (): Record<string, unknown> => {
    const value: Record<string, unknown> = { a: 1 };
    value.self = value;
    return value;
};

// The first log call is slow; no test should pay for it. It can take more than the 5 ms that a test may take
beforeAll(() => {
    printed(() => log.info('text', systemError()));
}, 60);

const consoleMethods = ['log', 'info', 'warn', 'error', 'dir'] as const;
const originalConsole = _.pick(console, consoleMethods);

afterEach(() => {
    jest.restoreAllMocks();
    loggers.logger.restoreConsole();
    loggers.resetTrustedErrorClasses();
    // The logger saves the console only once, in whichever test comes first, so each test must prove that it was saved
    assert.deepEqual(_.pick(console, consoleMethods), originalConsole);
});

describe('Error printing', () => {
    // These outputs are the ones of version 2.10.1. A caller that changes nothing keeps them.
    describe('output that must stay as it was', () => {
        _.forEach<[string, unknown[], string]>([
            ['text and object',              ['text', { a: 1 }], 'text {"a":1}'],
            ['object only',                  [{ a: 1 }], '{"a":1}'],
            ['object and object',            [{ a: 1 }, { b: 2 }], '{"a":1} {"b":2}'],
            ['array and text',               [[1], 'text'], '[1] {"0":"text"}'],
            ['number and text',              [5, 'text'], '5 {"0":"text"}'],
            ['date and text',                [new Date(0), 'text'], '"1970-01-01T00:00:00.000Z" {"0":"text"}'],
            ['object with a message, text',  [{ message: 'x' }, 'text'], '{"message":"x"} {"0":"text"}'],
            ['object with a level, text',    [{ level: 5 }, 'text'], '{"level":5} {"0":"text"}'],
            ['object with a timestamp, text', [{ timestamp: 5 }, 'text'], '{"timestamp":5} {"0":"text"}'],
            ['object and text',              [{ a: 1 }, 'text'], '{"a":1} {"0":"text"}'],
            ['object, texts, object',        [{ a: 1 }, 'one', 'two', { b: 2 }], '{"a":1} {"0":"one","1":"two","b":2}'],
            ['object with an unread getter', [{ get level() { return throwing(); }, toJSON: _.constant('ok') }, 'text'], '"ok" {"0":"text"}'],
            ['object with name and message', ['text', new (class { name = 'bob'; message = 'hi'; })()], 'text {"0":{"name":"bob","message":"hi"}}'],
            ['key __proto__',                [JSON.parse('{"__proto__":{"a":1}}')], '{"__proto__":{"a":1}}'],
            ['text and object with splat',   ['text', { splat: [1] }], 'text {"splat":[1]}'],
            ['placeholder and object',       ['text %j', { a: 1 }], 'text {"a":1}'],
            ['cycle without an error',       ['text', cyclic()], 'text [Unserializable]'],
        ], ([name, args, expected]) => {
            it(name, () => {
                expect(printed(() => log.info(...args))).toBe(`[INFO] ${expected}`);
                loggers.setTrustedErrorClasses([]);
                expect(printed(() => log.info(...args))).toBe(`[INFO] ${expected}`);
            });
        });

        it('keeps the values next to an error as JSON shows them', () => {
            const data = {
                // eslint-disable-next-line no-new-wrappers, unicorn/new-for-builtins -- JSON unwraps these objects, and so must the log
                number: new Number(5), text:   new String('a'), flag:   new Boolean(false), list:   [undefined, Symbol('s')],
                key:    { toJSON: (key: string) => key }, own:    JSON.parse('{"__proto__":1}') as unknown,
            };
            expect(printed(() => log.info('text', { error: plainError(), ...data })))
                .toBe('[INFO] text {"error":{"name":"Error"},"number":5,"text":"a","flag":false,"list":[null,null],"key":"key","own":{"__proto__":1}}');
        });

        it('keeps the message that %s shows today', () => {
            expect(printed(() => log.info('text %s', plainError()))).toContain(`Error: ${SECRET}`);
        });

        it('keeps the message that logger.log(level, text, error) shows today', () => {
            const line = printed(() => log.log('info', 'text', systemError()));
            expect(line).toStartWith(`[INFO] text ${SECRET} {"code":"ENOENT","errno":-2,"stack":"Error: ${SECRET}`);
        });

        it('keeps the message that console.dir shows today', () => {
            loggers.logger.interceptConsole();
            expect(printed(() => console.dir(plainError()))).toContain(`Error: ${SECRET}`);
        });

        it('keeps the fields that the error prints today, and adds its name', () => {
            expect(jsonOf(printed(() => log.info(systemError())))).toEqual({ name: 'Error', code: 'ENOENT', errno: -2 });
            expect(jsonOf(printed(() => log.info(new OwnError(SECRET))))).toEqual({ name: 'OwnError', code: 'OWN', context: { id: 7 } });
            expect(jsonOf(printed(() => log.info(new HttpError(SECRET))))).toEqual({
                name: 'HttpError', status: 404, message: SECRET, url: `https://${SECRET}/`,
            });
        });

        it('keeps a toJSON() result that is not an object with fields, next to the name', () => {
            expect(printed(() => log.info('text', { error: new JsonError(_.constant('short')) }))).toBe('[INFO] text {"error":{"name":"Error","toJSON":"short"}}');
            expect(printed(() => log.info('text', { error: new JsonError(() => [1, 2]) }))).toBe('[INFO] text {"error":{"name":"Error","toJSON":[1,2]}}');
        });

        it('does not limit the data around an error', () => {
            const items = _.repeat('[],', 1000);
            const text = _.repeat('x', 1001);
            const line = printed(() => log.info('text', { items: _.times(1001, _.constant([])), text, error: plainError() }));
            expect(line).toBe(`[INFO] text {"items":[${items}[]],"text":"${text}","error":{"name":"Error"}}`);
        });
    });

    describe('call forms', () => {
        const described = '{"name":"Error","code":"ENOENT","errno":-2}';

        _.forEach<[string, unknown[], string]>([
            ['object, text',            [{ error: systemError() }, 'text'], `text {"error":${described}}`],
            ['error only',              [systemError()], described],
            ['text, error',             ['text', systemError()], `text {"error":${described}}`],
            ['text, object',            ['text', { error: systemError() }], `text {"error":${described}}`],
            ['error, text',             [systemError(), 'text'], `text {"error":${described}}`],
            ['error, object',           [systemError(), { a: 1 }], `${described} {"a":1}`],
            ['text, object, error',     ['text', { a: 1 }, systemError()], `text {"a":1,"error":${described}}`],
            ['text, two errors',        ['text', systemError(), plainError()], `text {"1":{"name":"Error"},"error":${described}}`],
            ['error key already used',  ['text', plainError(), { error: 'mine' }], 'text {"0":{"name":"Error"},"error":"mine"}'],
            ['error key used before',   ['text', { error: 'mine' }, plainError()], 'text {"1":{"name":"Error"},"error":"mine"}'],
            ['object, texts, error',    [{ a: 1 }, 'one', 'two', plainError()], 'one two {"a":1,"error":{"name":"Error"}}'],
            ['object, text with percent', [{ error: plainError() }, '100% done'], '100% done {"error":{"name":"Error"}}'],
            ['object, text, value',     [{ error: plainError() }, 'text', 5], 'text {"0":5,"error":{"name":"Error"}}'],
            // The text stays second where the change would lose something
            ['key used twice',          [{ error: plainError() }, 'text', { error: 2 }], '{"error":{"name":"Error"}} {"0":"text","error":2}'],
            ['two errors',              [plainError(), 'text', systemError()], `{"name":"Error"} {"0":"text","error":${described}}`],
            ['object, placeholder',     [{ error: plainError() }, '100%d'], '{"error":{"name":"Error"}} {"0":"100%d"}'],
            ['level of the line',       [{ error: plainError(), level: 5 }, 'text'], '{"error":{"name":"Error"},"level":5} {"0":"text"}'],
            ['message of the line',     [{ error: plainError(), message: 'x' }, 'text'], '{"error":{"name":"Error"},"message":"x"} {"0":"text"}'],
            ['timestamp of the line',   [{ error: plainError(), timestamp: 5 }, 'text'], '{"error":{"name":"Error"},"timestamp":5} {"0":"text"}'],
            ['object with toJSON()',    [{ toJSON: () => ({ error: plainError() }) }, 'text'], '{"error":{"name":"Error"}} {"0":"text"}'],
            ['array with an error',     [[plainError()], 'text'], '[{"name":"Error"}] {"0":"text"}'],
            ['deep in arrays',          ['text', { a: [{ b: plainError() }] }], 'text {"a":[{"b":{"name":"Error"}}]}'],
        ], ([name, args, expected]) => {
            it(name, () => {
                expect(printed(() => log.info(...args))).toBe(`[INFO] ${expected}`);
            });
        });

        it('returns the same logger, for a chained call', () => {
            let result: unknown;
            expect(printed(() => {
                result = log.error({ error: plainError() }, 'text');
            })).toBe('[ERROR] text {"error":{"name":"Error"}}');
            expect(result).toBe(loggers.logger);
        });

        it('prints the error of logger.json and logger.log', () => {
            expect(printed(() => log.json({ error: plainError() }))).toBe('[INFO] {"error":{"name":"Error"}}');
            expect(printed(() => log.log({ level: 'info', message: 'text', error: plainError() }))).toBe('[INFO] text {"error":{"name":"Error"}}');
        });

        it('prints the error of an intercepted console call', () => {
            loggers.logger.interceptConsole();
            expect(printed(() => console.log(plainError(), 'text'))).toBe('[INFO] text {"error":{"name":"Error"},"source":"console"}');
        });
    });

    describe('name, code and status', () => {
        const show = (fields: Record<string, unknown>): unknown => jsonOf(printed(() => log.info(Object.defineProperties(
            plainError(), _.mapValues(fields, value => ({ value, enumerable: false }))
        ))));

        it('shows a text or number code and a numeric status', () => {
            expect(show({ code: 'E1', status: 500 })).toEqual({ name: 'Error', code: 'E1', status: 500 });
            expect(show({ code: 7, statusCode: 404 })).toEqual({ name: 'Error', code: 7, statusCode: 404 });
        });

        it('leaves out a code or status of another type', () => {
            expect(show({ code: { a: SECRET }, status: SECRET, statusCode: Number.NaN })).toEqual({ name: 'Error' });
        });

        it('uses "Error" when the name is empty or not text', () => {
            expect(show({ name: '' })).toEqual({ name: 'Error' });
            expect(show({ name: 5 })).toEqual({ name: 'Error' });
        });

        it('cuts a long name and a long code', () => {
            expect(show({ name: _.repeat('n', 100), code: _.repeat('c', 101) })).toEqual({
                name: _.repeat('n', 100), code: `${_.repeat('c', 100)}…[truncated]`,
            });
        });

        it('keeps the name when toJSON() gives an undefined one', () => {
            expect(jsonOf(printed(() => log.info(new JsonError(() => ({ name: undefined, a: 1 })))))).toEqual({ name: 'Error', a: 1 });
        });

        it('knows an error that another object gives from toJSON()', () => {
            expect(printed(() => log.info('text', { a: { toJSON: plainError } }))).toBe('[INFO] text {"a":{"name":"Error"}}');
        });

        it('knows an error from another realm', () => {
            const foreign: unknown = Object.setPrototypeOf(plainError(), { name: 'ForeignError' });
            expect(printed(() => log.info('text', { foreign }))).toBe('[INFO] text {"foreign":{"name":"ForeignError"}}');
        });

        it('knows an object that only inherits from Error', () => {
            expect(printed(() => log.info('text', { old: _.create(TypeError.prototype) as unknown }))).toBe('[INFO] text {"old":{"name":"TypeError"}}');
        });
    });

    describe('cause', () => {
        // Like `new Error(SECRET, { cause })`, which lint refuses because the oldest supported Node.js does not have it
        const setCause = (error: Error, cause: unknown): Error =>
            Object.defineProperty(error, 'cause', { value: cause, configurable: true, writable: true, enumerable: false });
        const withCause = (cause: unknown, fields = {}): Error => _.assign(setCause(plainError(), cause), fields);

        // The rule is the same in both forms, for classes that are not trusted
        _.forEach([['default form', null], ['strict form', []]] as const, ([form, classes]) => {
            const print = (error: Error): string => {
                if(classes) {
                    loggers.setTrustedErrorClasses(classes);
                }
                return printed(() => log.info('text', error));
            };

            it(`${form}: shows name and code of the cause of a failed fetch`, () => {
                const refused = _.assign(new Error(`connect ${SECRET}`), { code: 'ECONNREFUSED', errno: -61, address: SECRET });
                expect(print(setCause(new TypeError('fetch failed'), refused)))
                    .toBe('[INFO] text {"error":{"name":"TypeError","cause":{"name":"Error","code":"ECONNREFUSED"}}}');
            });

            it(`${form}: shows only name, code and status of a cause and of its own cause`, () => {
                const cause = _.assign(new HttpError(SECRET, { cause: withCause(undefined, { code: 'E2', message: SECRET }) }), { message: SECRET });
                expect(print(withCause(cause)))
                    .toBe('[INFO] text {"error":{"name":"Error","cause":{"name":"HttpError","status":404,"cause":{"name":"Error","code":"E2"}}}}');
            });

            it(`${form}: marks a cycle in the causes`, () => {
                const first = withCause(undefined, { code: 'E1' });
                const second = withCause(first, { code: 'E2' });
                setCause(first, second);
                expect(print(first)).toBe('[INFO] text {"error":{"name":"Error","code":"E1","cause":{"name":"Error","code":"E2","cause":"[Circular]"}}}');
                expect(print(withCause(first))).toBe('[INFO] text {"error":{"name":"Error","cause":{"name":"Error","code":"E1","cause":{"name":"Error","code":"E2","cause":"[Circular]"}}}}');
            });

            it(`${form}: limits the number of causes`, () => {
                const chain = (length: number): Error => withCause(length > 1 ? chain(length - 1) : undefined);
                const shown = (error: Error): string => {
                    print(error);
                    return printed(() => log.info(error));
                };
                expect(_.countBy(shown(chain(17)).match(/name|Truncated/g))).toEqual({ name: 17 });
                expect(_.countBy(shown(chain(18)).match(/name|Truncated/g))).toEqual({ name: 17, Truncated: 1 });
            });

            it(`${form}: leaves out a cause that is not an error or cannot be read`, () => {
                expect(print(withCause(SECRET))).toBe('[INFO] text {"error":{"name":"Error"}}');
                expect(print(withCause({ message: SECRET }))).toBe('[INFO] text {"error":{"name":"Error"}}');
                expect(print(Object.defineProperty(plainError(), 'cause', { get: throwing }))).toBe('[INFO] text {"error":{"name":"Error"}}');
            });
        });

        it('strict form: shows the message of a trusted cause of an error that is not trusted', () => {
            loggers.setTrustedErrorClasses([OwnError]);
            expect(printed(() => log.info('text', withCause(new OwnError('ours', {}, { cause: plainError() })))))
                .toBe('[INFO] text {"error":{"name":"Error","cause":{"name":"OwnError","code":"OWN","cause":{"name":"Error"},"message":"ours","context":{}}}}');
        });

        it('default form: keeps a cause that JSON shows today', () => {
            const cause = 'given';
            expect(printed(() => log.info('text', _.assign(plainError(), { cause })))).toBe('[INFO] text {"error":{"name":"Error","cause":"given"}}');
        });
    });

    describe('AggregateError', () => {
        it('lists only name, code and status of its errors, and the type of other values', () => {
            const error = new AggregateError([systemError(), SECRET, new HttpError(SECRET), new AggregateError([plainError()], SECRET)], SECRET);
            const shown = {
                error: { name: 'AggregateError', errors: [{ name: 'Error', code: 'ENOENT' }, '[string]', { name: 'HttpError', status: 404 }, { name: 'AggregateError' }] },
            };
            expect(jsonOf(printed(() => log.info('text', error)))).toEqual(shown);
            loggers.setTrustedErrorClasses([]);
            expect(jsonOf(printed(() => log.info('text', error)))).toEqual(shown);
        });

        it('lists ten errors and counts the rest', () => {
            const list = (count: number): unknown => jsonOf(printed(() => log.info(new AggregateError(_.times(count, plainError), SECRET)))).errors;
            expect(list(10)).toEqual(_.times(10, () => ({ name: 'Error' })));
            expect(list(13)).toEqual([..._.times(10, () => ({ name: 'Error' })), '[3 more]']);
        });

        it('survives a list that is not an array', () => {
            expect(printed(() => log.info(_.assign(new AggregateError([], SECRET), { errors: 5 })))).toBe('[INFO] {"name":"AggregateError"}');
        });

        it('survives an AggregateError that holds itself', () => {
            const error = new AggregateError([], SECRET);
            error.errors.push(error, plainError());
            expect(printed(() => log.info('text', error))).toBe('[INFO] text {"error":{"name":"AggregateError","errors":["[Circular]",{"name":"Error"}]}}');
        });
    });

    describe('values that JSON cannot hold, next to an error', () => {
        it('marks a cycle and still prints the error', () => {
            expect(printed(() => log.info('text', { data: cyclic(), error: plainError() })))
                .toBe('[INFO] text {"data":{"a":1,"self":"[Circular]"},"error":{"name":"Error"}}');
        });

        it('marks a cycle through the error itself', () => {
            const error: Error & { self?: unknown } = plainError();
            error.self = error;
            expect(printed(() => log.info('text', { error }))).toBe('[INFO] text {"error":{"name":"Error","self":"[Circular]"}}');
        });

        it('does not run a toJSON() again on its own result', () => {
            const data: Record<string, unknown> = { a: 1n, toJSON: () => data };
            expect(printed(() => log.info('text', { error: plainError(), data }))).toBe('[INFO] text {"error":{"name":"Error"},"data":{"a":"1"}}');
        });

        it('prints an error twice when it is given twice', () => {
            const error = plainError();
            expect(printed(() => log.info('text', { a: error, b: [error], c: 1n }))).toBe('[INFO] text {"a":{"name":"Error"},"b":[{"name":"Error"}],"c":"1"}');
        });

        it('marks a getter that throws, at the top and deeper, and does not throw', () => {
            const withBadGetter = (fields: object): Record<string, unknown> =>
                Object.defineProperty({ ...fields }, 'bad', { get: throwing, enumerable: true });
            expect(printed(() => log.info('text', withBadGetter({ error: plainError() }))))
                .toBe('[INFO] text {"error":{"name":"Error"},"bad":"[Unreadable]"}');
            expect(printed(() => log.info('text', { error: plainError(), deep: withBadGetter({}) })))
                .toBe('[INFO] text {"error":{"name":"Error"},"deep":{"bad":"[Unreadable]"}}');
            const revocable = Proxy.revocable({}, {});
            revocable.revoke();
            _.forEach([withBadGetter({}), { toJSON: throwing }, revocable.proxy], (deep) => {
                expect(printed(() => log.info('text', { deep }))).toBe('[INFO] text [Unserializable]');
            });
            expect(printed(() => log.json(withBadGetter({})))).toBe('[INFO] {"bad":"[Unreadable]"}');
        });

        it('marks getters of the error that throw', () => {
            const error = Object.defineProperties(plainError(), {
                name: { get: throwing }, code: { get: throwing }, extra: { get: throwing, enumerable: true },
            });
            expect(printed(() => log.info('text', { error }))).toBe('[INFO] text {"error":{"name":"[Unreadable]","code":"[Unreadable]","extra":"[Unreadable]"}}');
        });

        it('uses the fields of the error when its toJSON() throws', () => {
            const error = _.assign(new JsonError(throwing), { code: 'E1', result: undefined });
            expect(printed(() => log.info('text', { error }))).toBe('[INFO] text {"error":{"name":"Error","code":"E1"}}');
        });

        it('marks an object that cannot be read at all', () => {
            const revocable = Proxy.revocable({}, {});
            revocable.revoke();
            expect(printed(() => log.info('text', { error: plainError(), deep: { proxy: revocable.proxy } }))).toBe('[INFO] text {"error":{"name":"Error"},"deep":{"proxy":"[Unreadable]"}}');
        });

        it('gives other transports JSON as before, or a mark when a getter throws', () => {
            const jsonFor = (data: unknown): unknown => {
                const info = loggers.logger.format.transform({ level: 'info', message: 'text', data }) as Record<symbol, unknown>;
                return info[Symbol.for('message')];
            };
            expect(jsonFor(1)).toBe('{"data":1,"level":"info","message":"text"}');
            expect(jsonFor({ toJSON: throwing })).toBe('[Unserializable]');
        });

        it('leaves functions out, and turns dates into text', () => {
            const data = { list: [throwing], run: throwing, date: new Date(0), nothing: null };
            expect(printed(() => log.info('text', { error: plainError(), big: 1n, data })))
                .toBe('[INFO] text {"error":{"name":"Error"},"big":"1","data":{"list":[null],"date":"1970-01-01T00:00:00.000Z","nothing":null}}');
        });
    });

    describe('strict form', () => {
        const strict = (classes: loggers.ErrorClass[], ...args: unknown[]): string => {
            loggers.setTrustedErrorClasses(classes);
            return printed(() => log.info(...args));
        };

        it('shows only name, code and status of an error, in each call form', () => {
            const error = (): Error => _.assign(new HttpError(SECRET, { cause: systemError() }), { code: 'E1' });
            const shown = '{"name":"HttpError","code":"E1","status":404,"cause":{"name":"Error","code":"ENOENT"}}';
            expect(strict([], { error: error() }, 'text')).toBe(`[INFO] text {"error":${shown}}`);
            expect(strict([], error())).toBe(`[INFO] ${shown}`);
            expect(strict([], 'text', error())).toBe(`[INFO] text {"error":${shown}}`);
            expect(strict([], 'text', { error: error() })).toBe(`[INFO] text {"error":${shown}}`);
            expect(strict([], 'text %s 100%d', error())).toBe(`[INFO] text %s 100%d {"error":${shown}}`);
            expect(strict([], 'text', { a: [{ b: error() }] })).toBe(`[INFO] text {"a":[{"b":${shown}}]}`);
            expect(strict([], 'text', new AggregateError([error(), SECRET], SECRET)))
                .toBe(`[INFO] text {"error":{"name":"AggregateError","errors":[${shown},"[string]"]}}`);
        });

        it('hides private text in the other entry points of the logger', () => {
            loggers.setTrustedErrorClasses([]);
            const shown = '{"name":"HttpError","status":404}';
            const error = new HttpError(SECRET);
            expect(printed(() => log.log('info', 'text', error))).toBe(`[INFO] text {"error":${shown}}`);
            expect(printed(() => log.log('info', error))).toBe(`[INFO] ${shown}`);
            expect(printed(() => log.log({ level: 'info', message: 'text', error }))).toBe(`[INFO] text {"error":${shown}}`);
            expect(printed(() => log.json(error))).toBe(`[INFO] ${shown}`);
            expect(printed(() => log.noprefix('text', error))).toBe('text');
            loggers.logger.interceptConsole();
            expect(printed(() => console.log('text', error))).toBe(`[INFO] text {"error":${shown},"source":"console"}`);
            expect(printed(() => console.dir(error))).toBe('[INFO] { name: \'HttpError\', status: 404 } {"source":"console"}');
        });

        describe('with two more transports', () => {
            const { format } = winston;
            const formats = [
                undefined, // the text that the logger itself makes
                format.printf(entry => inspect(entry, { depth: 9 })), // all that the transport gets
                format.combine(format.errors({ stack: true, cause: true }), format.splat(), format.json()),
            ];
            const leaky = (): Error => new HttpError(SECRET, { cause: new OwnError(SECRET) });
            const entry = (fields: object): object => _.assign(fields, { level: 'info' });
            const child = (): Record<'log' | 'write' | 'child' | 'noprefix', AnyLog> =>
                loggers.logger.child({ error: leaky() }) as unknown as ReturnType<typeof child>;

            let transports: winston.transports.StreamTransportInstance[] = [];
            afterEach(() => {
                _.forEach(transports, transport => loggers.logger.remove(transport));
                transports = [];
            });

            _.forEach<Record<string, () => unknown>>({
                'level method':                () => log.error('text', leaky()),
                'object first':                () => log.error({ error: leaky() }, 'text'),
                'chained call':                () => (log.info('one') as typeof log).error('text', leaky()),
                'chained child call':          () => (child().log('info', 'one') as typeof log).info('text', leaky()),
                placeholder:                   () => log.info('text %s', { error: leaky() }),
                'message turned to text':      () => log.info([leaky()], { message: 'HttpError' }),
                'hidden by toJSON()':          () => log.info('text', { data: { error: leaky(), toJSON: _.constant('ok') }, error: leaky() }),
                'only hidden by toJSON()':     () => log.info('HttpError', { data: { error: leaky(), toJSON: _.constant('ok') } }),
                'entry with toJSON()':         () => log.info('text', { error: leaky(), toJSON: _.constant('ok') }),
                'log(level, text, error)':     () => log.log('info', 'text', leaky()),
                'log(level, %s, text, error)': () => log.log('info', 'text %s', 'more', leaky()),
                'log(level, %s, list)':        () => log.log('info', 'HttpError %s', [leaky()]),
                'log(level, error)':           () => log.log('info', leaky()),
                'log(level, list, message)':   () => log.log('info', [leaky()], { message: 'HttpError' }),
                'log(entry)':                  () => log.log(entry({ message: 'text', error: leaky() })),
                'log(error with level)':       () => log.log(entry(leaky())),
                'write(entry)':                () => loggers.logger.write(entry({ message: 'text', error: leaky() })),
                'write(error with level)':     () => loggers.logger.write(entry(leaky())),
                'json(error)':                 () => log.json(leaky()),
                'noprefix(error)':             () => log.noprefix('HttpError', leaky()),
                'child log(entry)':            () => child().log(entry({ message: 'text', error: leaky() })),
                'child log(error)':            () => child().log('info', leaky()),
                'child write(entry)':          () => child().write(entry({ message: 'text' })),
                'child write(error)':          () => child().write(entry(leaky())),
                'child of a child':            () => (child().child({}) as ReturnType<typeof child>).write(entry(leaky())),
            }, (call, name) => {
                it(`hides private text everywhere: ${name}`, () => {
                    const outputs = _.times(formats.length, () => new PassThrough({ encoding: 'utf8' }));
                    transports = _.map(outputs, (stream, idx) => new winston.transports.Stream({ stream, format: formats[idx] }));
                    _.forEach(transports, transport => loggers.logger.add(transport));
                    loggers.setTrustedErrorClasses([]);
                    const line = printed(call);
                    _.forEach([line, ..._.map(outputs, output => String(output.read()))], (text) => {
                        expect(text).toContain('HttpError');
                        expect(text).not.toContain(SECRET);
                    });
                });
            });
        });

        it('looks behind a toJSON() once, also in a cycle', () => {
            loggers.setTrustedErrorClasses([]);
            let calls = 0;
            const data: Record<string, unknown> = {
                toJSON() {
                    calls++;
                    return 'ok';
                },
            };
            data.self = data;
            expect(printed(() => log.info('text', { data }))).toBe('[INFO] text {"data":"ok"}');
            expect(calls).toBeWithin(1, 10);
        });

        it('does not run a getter that a placeholder does not run', () => {
            loggers.setTrustedErrorClasses([]);
            const data = Object.defineProperty({}, 'bad', { get: throwing, enumerable: true });
            expect(printed(() => log.log('info', 'text %s', data))).toStartWith('[INFO] text ');
        });

        it('keeps a text that belongs to a placeholder', () => {
            loggers.setTrustedErrorClasses([]);
            expect(printed(() => log.log('info', 'user %s failed', 'bob', plainError()))).toBe('[INFO] user bob failed {"error":{"name":"Error"}}');
        });

        it('hides what it cannot read or does not reach', () => {
            loggers.setTrustedErrorClasses([]);
            const bad = { error: plainError(), toJSON: throwing };
            expect(printed(() => log.info('text', { bad }))).toBe('[INFO] text {"bad":"[Unreadable]"}');
            const list = [cyclic(), _.times(1000, _.constant({})), { error: plainError() }];
            expect(printed(() => log.info('text', { list }))).toEndWith('],"[Truncated]"]}');
        });

        it('prints a line whose metadata has its own level', () => {
            expect(strict([], 'text', { level: 'high' })).toBe('[HIGH] text');
        });

        it('prints the fields of an object that is not an error, even if its message cannot be read', () => {
            class Odd {
                a = 1;
                get message(): string {
                    return throwing();
                }
            }
            expect(strict([], 'text', { odd: new Odd() })).toBe('[INFO] text {"odd":{"a":1}}');
        });

        it('shows message and context of a trusted class and of its subclasses, but no stack', () => {
            const fields = { cause: SECRET, stack: SECRET };
            const own = Object.defineProperties(new OwnError('ours', { id: 7 }), _.mapValues(fields, value => ({ value, enumerable: true })));
            expect(strict([OwnError], 'text', own)).toBe('[INFO] text {"error":{"name":"OwnError","code":"OWN","message":"ours","context":{"id":7}}}');
            expect(strict([TypeError, OwnError], 'text', new OwnChildError('ours', {})))
                .toBe('[INFO] text {"error":{"name":"OwnChildError","code":"OWN","message":"ours","context":{}}}');
            expect(strict([OwnChildError], 'text', own)).toBe('[INFO] text {"error":{"name":"OwnError","code":"OWN"}}');
        });

        it('keeps the text next to the message of a trusted error', () => {
            loggers.setTrustedErrorClasses([OwnError]);
            expect(printed(() => log.log('info', 'text', new OwnError('ours', {}))))
                .toBe('[INFO] text {"error":{"name":"OwnError","code":"OWN","message":"ours","context":{}}}');
        });

        it('hides the message of a foreign error in the context of a trusted one', () => {
            const error = new OwnError('ours', { reason: plainError(), again: undefined });
            error.context.again = error;
            expect(jsonOf(strict([OwnError], error))).toEqual({
                name: 'OwnError', code: 'OWN', message: 'ours', context: { reason: { name: 'Error' }, again: '[Circular]' },
            });
        });

        it('shows every message when Error itself is trusted', () => {
            expect(strict([Error], new TypeError('any'))).toBe('[INFO] {"name":"TypeError","message":"any"}');
        });

        it('keeps the data around an error', () => {
            const data = { text: _.repeat('x', 5000), list: [1, null, true], date: new Date(0), empty: {} };
            expect(jsonOf(strict([], 'text', data))).toEqual({ ...data, date: '1970-01-01T00:00:00.000Z' });
            expect(strict([])).toBe('[INFO]');
        });

        it('goes back to the first form after a reset', () => {
            loggers.setTrustedErrorClasses([]);
            loggers.resetTrustedErrorClasses();
            expect(printed(() => log.info(new OwnError(SECRET)))).toBe('[INFO] {"name":"OwnError","code":"OWN","context":{"id":7}}');
        });

        it('copies the list of classes', () => {
            const classes: loggers.ErrorClass[] = [];
            loggers.setTrustedErrorClasses(classes);
            classes.push(Error);
            expect(printed(() => log.info(plainError()))).toBe('[INFO] {"name":"Error"}');
        });

        it('refuses a value that is not an error class', () => {
            const values: unknown[] = [undefined, 'Error', Date, throwing];
            _.forEach(values, (value) => {
                expect(() => loggers.setTrustedErrorClasses([Error, value as loggers.ErrorClass])).toThrow('setTrustedErrorClasses: item 1 is not an error class');
            });
            expect(printed(() => log.info(systemError()))).toContain('"errno":-2');
        });
    });

    describe('size limits', () => {
        it('cuts a long message of a trusted error', () => {
            const message = _.repeat('m', 1000);
            loggers.setTrustedErrorClasses([OwnError]);
            expect(jsonOf(printed(() => log.info(new OwnError(message))))).toMatchObject({ message });
            const long: unknown = Object.defineProperty(new OwnError(''), 'message', { value: `${message}m`, enumerable: true });
            expect(jsonOf(printed(() => log.info(long)))).toMatchObject({ message: `${message}…[truncated]` });
        });

        it('limits the number of objects after a cycle, but not the errors', () => {
            const items = _.times(1001, _.constant({}));
            const line = jsonOf(printed(() => log.info('text', { self: cyclic(), items, error: plainError() })));
            // 1,000 objects: the list and what is left for its items
            expect(_.countBy(line.items as unknown[], item => (_.isString(item) ? item : 'object'))).toEqual({ object: 999, '[Truncated]': 2 });
            expect(line.error).toEqual({ name: 'Error' });
        });
    });
});
