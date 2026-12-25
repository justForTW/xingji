// Read-only custom business tool for the Harness spike.
// Demonstrates the DSH custom-tool registration contract:
//   ctx.tools.register(defineTool({ name, description, parameters, output,
//   execute }))
import { defineTool } from '@deepseek-ai/dsh-tools'
import { readdirSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'

export const name = 'list-dir'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'list_dir',
    description:
      'List the names of files and directories inside a directory. ' +
      'Read-only: it never creates, modifies, or deletes anything.',
    parameters: {
      path: {
        type: 'string',
        required: false,
        description: 'Directory to list; absolute or relative to the working directory. Defaults to the current directory.',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      const base = process.cwd()
      const dir = args.path
        ? (isAbsolute(args.path) ? args.path : resolve(base, args.path))
        : base
      const names = readdirSync(dir)
      return names.length ? names.join('\n') : '(empty directory)'
    },
  }))
}