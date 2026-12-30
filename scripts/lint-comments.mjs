const LIMIT = 10
const DIRECTIVE = /^\s*(?:@ts-|(?:oxlint|eslint)-(?:disable|enable)|\/\s*<reference\b)/
const NOTICE = /^!|^[\s*]*(?:@license\b|@preserve\b|SPDX-License-Identifier:|Copyright\b)/i

const maxLines = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Keep code comments short.' },
    schema: [],
  },
  create(context) {
    function report(first) {
      if (NOTICE.test(first.value)) return
      context.report({
        loc: first.loc,
        message: `Keep comments under ${LIMIT} lines. Retain only the constraint a reader could miss.`,
      })
    }

    return {
      Program() {
        const { sourceCode } = context
        let first
        let nextLine
        for (const comment of sourceCode.getAllComments()) {
          const { start, end } = comment.loc
          if (comment.type === 'Block') {
            if (end.line - start.line + 1 >= LIMIT) report(comment)
            continue
          }
          if (comment.type !== 'Line' || DIRECTIVE.test(comment.value)) continue
          if (sourceCode.lines[start.line - 1].slice(0, start.column).trim()) continue
          if (start.line !== nextLine) first = comment
          nextLine = start.line + 1
          if (start.line - first.loc.start.line + 1 === LIMIT) report(first)
        }
      },
    }
  },
}

export default {
  meta: { name: 'comments' },
  rules: { 'max-lines': maxLines },
}
