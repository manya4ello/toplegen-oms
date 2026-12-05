import 'reflect-metadata';
import { METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { AppModule } from '../../src/app.module';

const SRC = join(__dirname, '..', '..', 'src');

export interface RegisteredRoute {
  /** Controller class, handler method and its source file relative to src (posix). */
  controller: Function;
  handlerName: string;
  handler: Function;
  file: string;
  /** Joined controller + method path, always with a leading slash. */
  path: string;
  /** Numeric RequestMethod enum value from METHOD_METADATA. */
  method: number;
}

type ModuleRef = unknown;

function moduleClass(ref: ModuleRef): Function | undefined {
  if (typeof ref === 'function') return ref;
  if (ref && typeof ref === 'object') {
    const dynamic = ref as { module?: unknown; forwardRef?: () => unknown };
    if (typeof dynamic.forwardRef === 'function') return moduleClass(dynamic.forwardRef());
    if (typeof dynamic.module === 'function') return dynamic.module;
  }
  return undefined;
}

/** Controllers actually wired into the application: AppModule's import graph, dynamic modules included. */
export function registeredControllers(root: Function = AppModule): Function[] {
  const seen = new Set<Function>();
  const controllers = new Set<Function>();
  const visit = (ref: ModuleRef) => {
    const cls = moduleClass(ref);
    if (!cls || seen.has(cls)) return;
    seen.add(cls);
    const dynamic = ref && typeof ref === 'object' ? (ref as Record<string, unknown>) : {};
    const own = (key: string): unknown[] => [
      ...((Reflect.getMetadata(key, cls) as unknown[] | undefined) ?? []),
      ...((dynamic[key] as unknown[] | undefined) ?? []),
    ];
    for (const controller of own(MODULE_METADATA.CONTROLLERS)) {
      if (typeof controller === 'function') controllers.add(controller);
    }
    for (const imported of own(MODULE_METADATA.IMPORTS)) visit(imported);
  };
  visit(root);
  return [...controllers];
}

function controllerFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : controllerFiles(path);
    return name.endsWith('.controller.ts') ? [path] : [];
  });
}

/** Controller class -> source file, by loading every *.controller.ts under src. */
function controllerFileMap(): Map<Function, string> {
  const map = new Map<Function, string>();
  for (const file of controllerFiles(SRC)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const exported = require(file) as Record<string, unknown>;
    for (const value of Object.values(exported)) {
      if (typeof value === 'function' && Reflect.hasMetadata(PATH_METADATA, value)) {
        map.set(value, relative(SRC, file).split(sep).join('/'));
      }
    }
  }
  return map;
}

function joinPaths(...parts: string[]): string {
  const joined = parts.map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
  return `/${joined}`;
}

function asPaths(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  return [value === undefined ? '' : String(value)];
}

/** Every route registered through the module graph, read from Nest's own decorator metadata. */
export function registeredRoutes(): RegisteredRoute[] {
  const files = controllerFileMap();
  const routes: RegisteredRoute[] = [];
  for (const controller of registeredControllers()) {
    const names = new Set<string>();
    for (
      let proto = controller.prototype as object | null;
      proto && proto !== Object.prototype;
      proto = Object.getPrototypeOf(proto) as object | null
    ) {
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (name !== 'constructor') names.add(name);
      }
    }
    for (const handlerName of names) {
      const handler = (controller.prototype as Record<string, unknown>)[handlerName];
      if (typeof handler !== 'function') continue;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as number | undefined;
      if (method === undefined) continue;
      for (const base of asPaths(Reflect.getMetadata(PATH_METADATA, controller))) {
        for (const own of asPaths(Reflect.getMetadata(PATH_METADATA, handler))) {
          routes.push({
            controller,
            handlerName,
            handler,
            file: files.get(controller) ?? `<unknown file for ${controller.name}>`,
            path: joinPaths(base, own),
            method,
          });
        }
      }
    }
  }
  return routes;
}
