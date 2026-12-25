import { describe, it, expect, afterEach, beforeAll, jest, spyOn } from 'bun:test';

import * as loggers from '../src/index.ts';
const logger        = loggers.logger;
const expressLogger = loggers.middleware;

import http from 'node:http';
import request from 'supertest';

import morgan from 'morgan';

import _ from 'lodash';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { WriteStream } from 'node:tty';

interface ConsoleWithStreams extends Console {
    _stdout: WriteStream
    _stderr: WriteStream
}

interface ExpressRequestWithUser extends IncomingMessage {
    user?:  { _id: string }
    route?: { path: string }
}

type LoggerMethods = 'info' | 'warn' | 'error' | 'debug';

const okResponse = (req: IncomingMessage, res: ServerResponse) =>
    expressLogger(req, res, function onNext() { res.end('OK'); });

const __filename = fileURLToPath(import.meta.url);
const myTestPath = __filename.slice(__filename.lastIndexOf(path.sep, __filename.lastIndexOf(path.sep) - 1) + 1, __filename.length);

const consoleStreams = console as unknown as ConsoleWithStreams & Record<string, (...args: unknown[]) => void>;

const methodLogger = logger as unknown as Record<LoggerMethods, (...args: unknown[]) => void>;
const morganExtras = morgan as unknown as Record<string, unknown>;

// The first HTTP requests are slow, because their code is not loaded and compiled yet; no test should pay for that.
// They can take more than the 5 ms that a test may take
beforeAll(async () => {
    spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));
    for(let i = 0; i < 5; i++) {
        await request(http.createServer(okResponse)).get('/');
    }
    jest.restoreAllMocks();
}, 1000);

// The logger and the console are shared by all tests. Undo changes here, not in a test: this also runs after a failure
afterEach(() => {
    jest.restoreAllMocks();
    logger.restoreConsole();
    loggers.resetTimezone();
    Reflect.deleteProperty(logger, 'level'); // uncovers the level of the base logger again
});

describe('Logging', () => {
    describe('Basic logger', () => {
        it('should provide a "logger" and "middleware"', () => {
            expect.assertions(3);
            expect(loggers.middleware).toBeInstanceOf(Object);
            expect(loggers).toHaveProperty('logger', expect.objectContaining({ level: 'debug' }));
            expect(loggers).toHaveProperty('noprefix', 'noprefix');
        });

        describe('Methods', () => {
            _.forEach(['info', 'warn', 'error', 'debug'], (level) => {
                it(`logging at level ${level} should have proper format`, () => {
                    expect.assertions(1);

                    const spyOnStream = spyOn((level == 'error' || level == 'debug') ? consoleStreams._stderr : consoleStreams._stdout, 'write').mockImplementation(_.constant(true));
                    methodLogger[level as LoggerMethods]('hi');

                    expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^\\[\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}.\\d{3}(\\+0000|Z)\\] \\[${level.toLocaleUpperCase()}\\] hi\\n$`)));
                });
            });
        });

        it('logging should handle multiple strings followed by object', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));
            methodLogger.info('hello', 'world', { obj: 1 });

            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/\[INFO\] hello world \{"obj":1\}\n$/));
        });

        it('logging should handle three strings', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));
            methodLogger.info('hello', 'world', 'test');

            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/\[INFO\] hello world test\n$/));
        });

        it('logging should handle multiple non-object args after strings', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));
            methodLogger.info('hello', 123, 456);

            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/\[INFO\] hello \{"0":123,"1":456\}\n$/));
        });

        it('logging should handle string with multiple objects', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));
            methodLogger.info('hello', { a: 1 }, { b: 2 });

            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/\[INFO\] hello \{"a":1,"b":2\}\n$/));
        });

        it('logging should handle single non-object primitive', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));
            methodLogger.info(123);

            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/\[INFO\] 123\n$/));
        });

        it('logging should handle number followed by object', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));
            methodLogger.info(123, { meta: 'data' });

            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/\[INFO\] 123 \{"meta":"data"\}\n$/));
        });

        it('logging should allow empty message', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));
            methodLogger.info();

            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/^\[.*\] \[INFO\]\n$/));
        });

        it('logging with two strings should not include metadata braces', () => {
            expect.assertions(2);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));
            methodLogger.info('first', 'second');

            const output = spyOnStream.mock.calls[spyOnStream.mock.calls.length - 1][0];
            expect(output).toMatch(/\[INFO\] first second\n$/);
            // Critical: no braces should appear (would fail if empty metadata {} is added)
            expect(output).not.toContain('{');
        });

        it('logging with 2+ args where first is not string should have metadata', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));
            methodLogger.info(null, { meta: 'data' });

            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/\{"meta":"data"\}/));
        });
    });

    describe('Console', () => {
        it('intercepting and restoring console should work', () => {
            expect.assertions(10);
            const orig_console: Record<string, (...args: unknown[]) => void> = {};
            _.forEach(['log', 'info', 'warn', 'error', 'dir'], (f) => {
                orig_console[f] = consoleStreams[f];
            });
            logger.interceptConsole();
            _.forEach(['log', 'info', 'warn', 'error', 'dir'], (f) => {
                expect(consoleStreams[f]).not.toBe(orig_console[f]);
            });
            logger.restoreConsole();
            _.forEach(['log', 'info', 'warn', 'error', 'dir'], (f) => {
                expect(consoleStreams[f]).toBe(orig_console[f]);
            });
        });

        it('intercepting and restoring console multiple times should work', () => {
            expect.assertions(15);
            const orig_console: Record<string, (...args: unknown[]) => void> = {};
            _.forEach(['log', 'info', 'warn', 'error', 'dir'], (f) => {
                orig_console[f] = consoleStreams[f];
            });
            logger.interceptConsole();
            logger.interceptConsole();
            _.forEach(['log', 'info', 'warn', 'error', 'dir'], (f) => {
                expect(consoleStreams[f]).not.toBe(orig_console[f]);
            });

            logger.restoreConsole();
            _.forEach(['log', 'info', 'warn', 'error', 'dir'], (f) => {
                expect(consoleStreams[f]).toBe(orig_console[f]);
            });
            logger.restoreConsole();
            _.forEach(['log', 'info', 'warn', 'error', 'dir'], (f) => {
                expect(consoleStreams[f]).toBe(orig_console[f]);
            });
        });

        it('intercepting twice then restoring once should reset console', () => {
            expect.assertions(8);
            const orig_console: Record<string, (...args: unknown[]) => void> = {};
            _.forEach(['log', 'info', 'warn', 'error', 'dir'], (f) => {
                orig_console[f] = consoleStreams[f];
            });

            logger.interceptConsole();
            logger.interceptConsole();

            const spyOnInfo = spyOn(methodLogger, 'info').mockImplementation((..._args: unknown[]) => _.noop());
            console.log('during');
            expect(spyOnInfo).toHaveBeenCalledWith('during', { source: 'console' });

            logger.restoreConsole();
            spyOnInfo.mockClear();
            const origLogSpy = spyOn(consoleStreams, 'log').mockImplementation((..._args: unknown[]) => _.noop());
            console.log('after');
            expect(spyOnInfo).not.toHaveBeenCalled();
            expect(origLogSpy).toHaveBeenCalledWith('after');
            origLogSpy.mockRestore();
            spyOnInfo.mockRestore();

            _.forEach(['log', 'info', 'warn', 'error', 'dir'], (f) => {
                expect(consoleStreams[f]).toBe(orig_console[f]);
            });
        });

        describe('Methods', () => {
            _.forEach(['log', 'info', 'warn'], (level) => {
                it(`Check level ${level} on console with no arg`, () => {
                    expect.assertions(1);
                    const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));
                    logger.interceptConsole();
                    consoleStreams[level]();

                    expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^\\[\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}.\\d{3}(\\+0000|Z)\\] \\[${_.toUpper(_.replace(level, 'log', 'info'))}\\] \\{"source":"console"\\}\\n$`)));
                });

                it(`Check level ${level} on console`, () => {
                    expect.assertions(1);
                    const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));
                    logger.interceptConsole();
                    consoleStreams[level]('hi');

                    expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^\\[\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}.\\d{3}(\\+0000|Z)\\] \\[${_.toUpper(_.replace(level, 'log', 'info'))}\\] hi \\{"source":"console"\\}\\n$`)));
                });
            });

            it('Check level error on console with no arg', () => {
                expect.assertions(1);

                const spyOnStream = spyOn(consoleStreams._stderr, 'write').mockImplementation(_.constant(true));
                logger.interceptConsole();
                console.error();

                expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^\\[\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}.\\d{3}(\\+0000|Z)\\] \\[ERROR\\] \\{"source":"console","stacktrace":"[^)]*${myTestPath}:[^}]*\\}\n$`)));
            });

            it('Check level error on console', () => {
                expect.assertions(1);

                const spyOnStream = spyOn(consoleStreams._stderr, 'write').mockImplementation(_.constant(true));
                logger.interceptConsole();
                console.error('hi');

                expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^\\[\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}.\\d{3}(\\+0000|Z)\\] \\[ERROR\\] hi \\{"source":"console","stacktrace":"[^)]*${myTestPath}:[^}]*\\}\n$`)));
            });

            it('Check dir helper on console', () => {
                expect.assertions(1);
                const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));
                logger.interceptConsole();
                console.dir({ some: 'object' });

                expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}(\+0000|Z)\] \[INFO\] \{ some: 'object' \} \{"source":"console"\}\n$/));
            });
        });

        it('console logging overriding source should work', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));
            logger.interceptConsole();
            console.log('hi', { source: 'other' });

            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/\[INFO\] hi \{"source":"other"\}\n$/));
        });

        it('console logging an object should work', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));
            logger.interceptConsole();
            console.log('hi', { some: 'object' });

            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/\[INFO\] hi \{"some":"object","source":"console"\}\n$/));
        });

        it('console interception should add source when last arg is non-plain-object', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));

            logger.interceptConsole();
            // Pass an array (truthy but not a plain object)
            // With &&: evaluates _.isPlainObject([1,2]) = false, so hasExistingSource = false, source added
            // With ||: short-circuits to true (array is truthy), so hasExistingSource = true, source NOT added (WRONG!)
            console.log('test', [1, 2]);

            // Should have source: console added (not treated as existing source)
            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/\[INFO\] test \{"0":\[1,2\],"source":"console"\}\n$/));
        });
    });

    describe('Express', () => {
        it('express middleware should log things', async () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));

            return request(http.createServer(okResponse))
            .get('/some/path')
            .set('Referrer', 'http://example.com/some/referrer')
            .expect(() => {
                expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}(\+0000|Z)\] \S*GET \/some\/path \*\*\* [^ ]*32m200 \S*[\d.]ms http:\/\/example.com\/some\/referrer [^[]*\[[^\]]*\] ~-~\n$/));
            });
        });

        it('express middleware should create color formatter which is re-used', async () => {
            expect.assertions(6);
            spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));
            let origFormatter: unknown;

            return request(http.createServer(okResponse))
            .get('/some/path')
            .expect(() => {
                expect(morganExtras).toHaveProperty('mydev');
                const mydev = morganExtras.mydev as Record<string, unknown>;
                expect(mydev).toHaveProperty('colorFormatter32');
                expect(mydev.colorFormatter32).toBeInstanceOf(Function);
                origFormatter = mydev.colorFormatter32;
            })
            .then(() => {
                return request(http.createServer(okResponse))
                .get('/some/path')
                .expect(() => {
                    expect(morganExtras).toHaveProperty('mydev');
                    const mydev2 = morganExtras.mydev as Record<string, unknown>;
                    expect(mydev2).toHaveProperty('colorFormatter32');
                    expect(mydev2.colorFormatter32).toBe(origFormatter);
                });
            });
        });

        it('express middleware should handle request details', async () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));

            return request(http.createServer((req, res) => {
                return expressLogger(req, res, function onNext() {
                    (req as ExpressRequestWithUser).user = { _id: 'fake_user_id' };
                    (req as ExpressRequestWithUser).route = { path: '/some/fake/route/path' };
                    res.end('OK');
                });
            }))
                .get('/some/path')
                .set('Referrer', 'http://example.com/some/referrer')
                .expect(() => {
                    expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}(\+0000|Z)\] \S*GET \/some\/path \/some\/fake\/route\/path [^ ]*32m200 \S*[\d.]ms http:\/\/example.com\/some\/referrer [^[]*\[[^\]]*\] ~fake_user_id~\n$/));
                });
        });

        it('express middleware should handle case of logging where there is no res._header', () => {
            expect.assertions(1);
            const req = {
                method:     'GET',
                url:        '/some/path',
                headers:    { referrer: 'http://example.com/some/referrer' },
                connection: { remoteAddress: '127.0.0.1' },
                _startAt:   [0, 0],
            } as unknown as IncomingMessage;
            const res = {
                statusCode: 200,
                _header:    undefined,
                _startAt:   [0, 0],
            } as unknown as ServerResponse;

            const line = (morgan as unknown as Record<string, unknown>).mydev as (tokens: morgan.TokenIndexer<IncomingMessage, ServerResponse>, req: IncomingMessage, res: ServerResponse) => string;

            const output = line(morgan as unknown as morgan.TokenIndexer<IncomingMessage, ServerResponse>, req, res);
            expect(output).toMatch(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}(\+0000|Z)\] \x1b\[90mGET \/some\/path \*\*\* \x1b\[32m- \x1b\[90m0\.00000ms http:\/\/example.com\/some\/referrer \x1b\[0m\[127.0.0.1\] ~-~$/);
        });

        _.forEach([
            [200, 32],
            [300, 36],
            [400, 33],
            [500, 31],
        ], (status_color) => {
            it(`express middleware should colorize status ${status_color[0]} properly`, async () => {
                expect.assertions(2);
                const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));

                return request(http.createServer((req, res) => {
                    return expressLogger(req, res, function onNext() {
                        res.writeHead(status_color[0]);
                        res.end();
                    });
                }))
                .get('/some/path')
                .set('Referrer', 'http://example.com/some/referrer')
                .expect(() => {
                    expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^\\[\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}.\\d{3}(\\+0000|Z)\\] \\S*GET /some/path \\*\\*\\* [^ ]*${status_color[1]}m${status_color[0]} \\S*[0-9.]+ms http://example.com/some/referrer \\S*\\[[^\\]]*\\] ~-~\\n$`)));
                    const mydevColor = morganExtras.mydev as Record<string, unknown>;
                    expect(mydevColor).toHaveProperty(`colorFormatter${status_color[1]}`, expect.any(Function));
                });
            });
        });
    });

    describe('Edge cases', () => {
        it('should handle BigInt values without throwing', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));

            const data = { big: BigInt(9007199254740991) };

            // Should not throw
            methodLogger.info('bigint test', data);

            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/\[INFO\] bigint test \[Unserializable\]/));
        });

        it('should handle frozen objects in console interception', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));

            logger.interceptConsole();
            const frozen = Object.freeze({ immutable: 'data' });

            // Should not throw - we no longer mutate user objects
            console.log('frozen test', frozen);

            // The frozen object should be logged, and source: console added separately
            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/\[INFO\] frozen test \{"immutable":"data","source":"console"\}\n$/));
        });

        it('should handle array metadata correctly (not spread into numbered keys)', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));

            methodLogger.info('array test', [1, 2, 3]);

            // Arrays should become { "0": [1,2,3] }, not spread into { "0": 1, "1": 2, "2": 3 }
            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/\[INFO\] array test \{"0":\[1,2,3\]\}/));
        });

        it('should handle unicode and special characters', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));

            methodLogger.info('unicode: 你好 🎉 émojis');

            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/\[INFO\] unicode: 你好 🎉 émojis/));
        });

        it('should handle very large objects', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));

            const largeObj: Record<string, number> = {};
            for(let i = 0; i < 1000; i++) {
                largeObj[`key${i}`] = i;
            }

            // Should not throw or hang
            methodLogger.info('large object', largeObj);

            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/\[INFO\] large object \{.*"key999":999.*\}/));
        });

        it('should handle null and undefined in metadata', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));

            methodLogger.info('nullish test', { nullVal: null, undefVal: undefined });

            // undefined values are typically omitted by JSON.stringify, null is preserved
            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/\[INFO\] nullish test \{"nullVal":null\}/));
        });

        it('logger.json() should output without message prefix', () => {
            expect.assertions(1);
            const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));

            logger.json({ event: 'test' });

            // The format should be: [timestamp] [INFO] {"event":"test"} - no message text between [INFO] and the JSON
            // NOT: [timestamp] [INFO] some_message {"event":"test"}
            expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/\[INFO\] \{"event":"test"\}\n$/));
        });

        _.forEach([
            ['error', { error: true, warn: false, info: false, debug: false }],
            ['warn',  { error: true, warn: true, info: false, debug: false }],
            ['info',  { error: true, warn: true, info: true, debug: false }],
            ['debug', { error: true, warn: true, info: true, debug: true }],
        ] as const, ([level, enabled]) => {
            it(`level guards should show which levels are enabled at level ${level}`, () => {
                expect.assertions(2);
                logger.level = level;

                const guards = {
                    error: loggers.isErrorEnabled,
                    warn:  loggers.isWarnEnabled,
                    info:  loggers.isInfoEnabled,
                    debug: loggers.isDebugEnabled,
                };
                expect(_.mapValues(guards, isEnabled => isEnabled())).toEqual(enabled);
                expect(_.mapValues(guards, (_guard, name) => loggers.isLevelEnabled(name))).toEqual(enabled);
            });
        });

        it('morganStream should pass errors to callback when logger.log throws', () => {
            expect.assertions(2);

            spyOn(logger, 'log').mockImplementation(() => {
                throw new Error('Test error from logger.log');
            });

            // Spy on the callback to capture the error passed to it
            let capturedError: Error | null | undefined;
            const mockCallback = (err?: Error | null) => {
                capturedError = err;
            };

            // Get the write implementation from morganStream
            // eslint-disable-next-line @typescript-eslint/unbound-method -- Need to access internal write method
            const writeImpl = logger.morganStream._write;

            // Call write directly with our mock callback
            writeImpl.call(logger.morganStream, Buffer.from('test message'), 'utf8', mockCallback);

            // Verify the callback received the error
            expect(capturedError).toBeInstanceOf(Error);
            expect(capturedError!.message).toBe('Test error from logger.log');
        });

        it('morganStream should wrap non-Error throws in Error', () => {
            expect.assertions(2);

            spyOn(logger, 'log').mockImplementation(() => {
                // eslint-disable-next-line @typescript-eslint/only-throw-error -- Intentionally testing non-Error throw handling
                throw 'string error';
            });

            // Spy on the callback to capture the error passed to it
            let capturedError: Error | null | undefined;
            const mockCallback = (err?: Error | null) => {
                capturedError = err;
            };

            // Get the write implementation from morganStream
            // eslint-disable-next-line @typescript-eslint/unbound-method -- Need to access internal write method
            const writeImpl = logger.morganStream._write;

            // Call write directly with our mock callback
            writeImpl.call(logger.morganStream, Buffer.from('test message'), 'utf8', mockCallback);

            // Verify the callback received the wrapped error
            expect(capturedError).toBeInstanceOf(Error);
            expect(capturedError!.message).toBe('string error');
        });
    });

    describe('Timezone configuration', () => {
        it('default timezone should be UTC', () => {
            expect.assertions(1);
            expect(loggers.getTimezone()).toBe('UTC');
        });

        describe('Timezone operations', () => {
            it('setTimezone should update the current timezone', () => {
                expect.assertions(2);
                loggers.setTimezone('America/New_York');
                expect(loggers.getTimezone()).toBe('America/New_York');

                loggers.setTimezone('Europe/London');
                expect(loggers.getTimezone()).toBe('Europe/London');
            });

            it('setTimezone should throw for invalid timezone', () => {
                expect.assertions(2);
                expect(() => loggers.setTimezone('Invalid/Timezone')).toThrow('Invalid timezone');
                expect(() => loggers.setTimezone('NotATimezone')).toThrow('Must be a valid IANA timezone identifier');
            });

            it('resetTimezone should restore UTC', () => {
                expect.assertions(2);
                loggers.setTimezone('Asia/Tokyo');
                expect(loggers.getTimezone()).toBe('Asia/Tokyo');

                loggers.resetTimezone();
                expect(loggers.getTimezone()).toBe('UTC');
            });

            it('UTC timestamps should end with Z', () => {
                expect.assertions(1);
                const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));

                loggers.resetTimezone();
                methodLogger.info('UTC test');

                expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\]/));
            });

            it('non-UTC timestamps should have offset notation', () => {
                expect.assertions(1);
                const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));

                loggers.setTimezone('America/New_York');
                methodLogger.info('Eastern test');

                // Non-UTC timezones produce offset notation like +05:00 or -05:00
                expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}\]/));
            });

            it('morgan middleware should respect timezone setting', async () => {
                expect.assertions(1);
                const spyOnStream = spyOn(consoleStreams._stdout, 'write').mockImplementation(_.constant(true));

                loggers.setTimezone('America/Los_Angeles');

                return request(http.createServer(okResponse))
                    .get('/timezone/test')
                    .expect(() => {
                        // Morgan also uses LUXON_FORMAT_NOW via the timestamp token, so should show offset
                        expect(spyOnStream).toHaveBeenCalledWith(expect.stringMatching(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}\]/));
                    });
            });
        });
    });
});
