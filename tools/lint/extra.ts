// Lint rules that `bun lint` does not have built in, or checks less strictly.
// Turn one on with "extra/<name>" in the lint config. No package is needed to load this file.

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- syntax tree nodes come from the linter without types
type Node = any
type Visitor = Record<string, (node: Node) => void>
type Report = (node: Node, message?: string) => void
interface Rule {
  create(context: Node): Visitor
}

/** A rule that reports `message` unless the check passes its own. */
const rule = (
  message: string,
  visit: (report: Report, context: Node) => Visitor
): Rule => ({
  create: (context) =>
    visit(
      (node, own) => context.report({ node, message: own ?? message }),
      context
    ),
})
/** A rule that reports whatever matches the selectors. */
const ban = (message: string, ...selectors: string[]): Rule =>
  rule(message, (report) =>
    Object.fromEntries(selectors.map((s) => [s, (node: Node) => report(node)]))
  )

// JSX helpers. An element's name is only a string for tags such as <div>.
const tag = (open: Node): string =>
  open.name.type === 'JSXIdentifier' && /^[a-z]/.test(open.name.name)
    ? open.name.name
    : ''
const attribute = (open: Node, name: string): Node =>
  open.attributes.find((a: Node) => a.name?.name === name)
const hasSpread = (open: Node): boolean =>
  open.attributes.some((a: Node) => a.type === 'JSXSpreadAttribute')
/** The value of an attribute: a string, true for a bare attribute, the expression otherwise. */
const value = (attr: Node): Node => {
  const v =
    attr?.value?.type === 'JSXExpressionContainer'
      ? attr.value.expression
      : attr?.value
  return attr && !attr.value ? true : v?.type === 'Literal' ? v.value : v
}
const isHidden = (open: Node): boolean => {
  const hidden = attribute(open, 'aria-hidden')
  return !!hidden && ![false, 'false'].includes(value(hidden))
}
const isBlank = (child: Node): boolean =>
  (child.type === 'JSXText' && !child.value.trim()) ||
  (child.type === 'JSXElement' && isHidden(child.openingElement))

// Function helpers.
const isFunction = (node: Node): boolean =>
  /Function(Expression|Declaration)$/.test(node.type)
const enclosing = (node: Node, test: (n: Node) => boolean): Node => {
  let n = node.parent
  while (n && !test(n)) n = n.parent
  return n
}
const nameOf = (node: Node): string =>
  node.id?.name ??
  (node.parent.type === 'VariableDeclarator'
    ? node.parent.id.name
    : node.parent.type === 'Property' && !node.parent.method
      ? node.parent.key.name
      : undefined) ??
  ''
const isString = (node: Node): boolean =>
  node?.type === 'Literal' && typeof node.value === 'string'
const variable = (context: Node, id: Node): Node => {
  let scope = context.sourceCode.getScope(id)
  while (scope && !scope.set.has(id.name)) scope = scope.upper
  return scope?.set.get(id.name)
}
/** The function that has `id` as its parameter number `index`. */
const ownerOfParam = (context: Node, id: Node, index: number): Node => {
  const def = id?.type === 'Identifier' && variable(context, id)?.defs[0]
  return def?.type === 'Parameter' && def.node.params[index] === def.name
    ? def.node
    : undefined
}
/** Whether nothing after `node` in its block can run. */
const exits = (node: Node): boolean => {
  if (node?.type === 'BlockStatement') return exits(node.body.at(-1))
  if (node?.type === 'IfStatement')
    return exits(node.consequent) && exits(node.alternate)
  if (node?.type === 'SwitchStatement')
    return (
      node.cases.some((c: Node) => !c.test) &&
      node.cases.every(
        (c: Node) => !c.consequent.length || exits(c.consequent.at(-1))
      )
    )
  return /^(Return|Throw|Break|Continue)Statement$/.test(node?.type)
}
const isDirective = (node: Node, text: string): boolean =>
  node?.type === 'ExpressionStatement' && node.expression.value === text
const directives = (fn: Node): Node[] =>
  fn.body?.type === 'BlockStatement' ? fn.body.body : []

const RESTRICTED = new Set(
  'AggregateError Array ArrayBuffer Atomics BigInt BigInt64Array BigUint64Array Boolean DataView Date Error EvalError FinalizationRegistry Float32Array Float64Array Function Int16Array Int32Array Int8Array Intl JSON Map Math Number Object Promise Proxy RangeError ReferenceError Reflect RegExp Set SharedArrayBuffer String Symbol SyntaxError TypeError URIError Uint16Array Uint32Array Uint8Array Uint8ClampedArray WeakMap WeakRef WeakSet constructor decodeURI decodeURIComponent encodeURI encodeURIComponent escape hasOwnProperty isFinite isNaN isPrototypeOf parseFloat parseInt propertyIsEnumerable toLocaleString toString unescape valueOf'.split(
    ' '
  )
)
const FOCUSABLE_ROLE =
  /^(button|checkbox|columnheader|combobox|gridcell|link|menuitem|menuitemcheckbox|menuitemradio|option|radio|row|rowheader|scrollbar|searchbox|slider|switch|tab|textbox|treeitem)$/
const FOCUSABLE_TAG =
  /^(a|audio|button|canvas|input|option|select|summary|textarea|th|tr|video)$/
/** Tags with a role of their own. */
const OWN_ROLE =
  /^(address|article|aside|audio|blockquote|br|button|canvas|caption|code|dd|del|details|dfn|dialog|dl|dt|em|embed|fieldset|figcaption|figure|form|h[1-6]|hr|html|iframe|img|input|ins|label|legend|li|main|mark|marquee|math|menu|meter|nav|ol|optgroup|option|output|p|pre|progress|ruby|search|select|strong|sub|sup|svg|table|tbody|td|textarea|tfoot|th|thead|time|tr|ul|video)$/
const HANDLER =
  /^on(Click|ContextMenu|DoubleClick|Drag(End|Enter|Leave|Over|Start)?|Drop|Focus|Blur|Key(Down|Press|Up)|Mouse(Down|Enter|Leave|Move|Out|Over|Up))$/
const TAG_ROLE =
  /^(article|banner|blockquote|button|caption|cell|checkbox|code|columnheader|complementary|contentinfo|deletion|emphasis|figure|form|grid|gridcell|group|heading|insertion|link|list|listitem|main|mark|meter|navigation|paragraph|radio|region|row|rowgroup|rowheader|search|searchbox|separator|strong|subscript|superscript|table|term|textbox|time)\b/
const NATIVE_ROLE: Record<string, string> = {
  a: 'link',
  article: 'article',
  aside: 'complementary',
  button: 'button',
  footer: 'contentinfo',
  form: 'form',
  header: 'banner',
  li: 'listitem',
  main: 'main',
  nav: 'navigation',
  ol: 'list',
  section: 'region',
  table: 'table',
  td: 'cell',
  tr: 'row',
  ul: 'list',
}
const EFFECT = /^use(Effect|LayoutEffect|InsertionEffect)$/
const HOOK_WITH_DEPS =
  /^use(Effect|LayoutEffect|InsertionEffect|Callback|Memo)$/

const NEEDS_NEW =
  /^(ArrayBuffer|Big(Int|Uint)64Array|DataView|FinalizationRegistry|Float(32|64)Array|Int(8|16|32)Array|Map|Promise|Proxy|Set|SharedArrayBuffer|Uint(8|16|32)Array|Uint8ClampedArray|WeakMap|WeakRef|WeakSet)$/
/** Every use of a global function, also as `window.name`, unless the file has its own. */
const banGlobal = (name: string, report: Report, context: Node): Visitor => ({
  [`Identifier[name="${name}"]`](id) {
    const { type, object, property, computed } = id.parent
    if (type === 'MemberExpression' && property === id && !computed) {
      if (/^(globalThis|window)$/.test(object.name)) report(id)
    } else if (
      !(type === 'Property' && id.parent.key === id && !id.parent.shorthand) &&
      !variable(context, id)?.defs.length
    )
      report(id)
  },
})

export default {
  meta: { name: 'extra' },
  rules: {
    // Accessibility
    'no-svg-without-title': rule(
      'Give the <svg> a <title> as a direct child, or hide it with aria-hidden="true".',
      (report) => ({
        JSXElement({ openingElement: open, children }) {
          if (
            tag(open) !== 'svg' ||
            open.selfClosing ||
            [true, 'true'].includes(value(attribute(open, 'aria-hidden')))
          )
            return
          const role = value(attribute(open, 'role'))
          if (role === 'none' || role === 'presentation') return
          if (
            attribute(open, 'aria-label') ||
            attribute(open, 'aria-labelledby')
          )
            return
          if (
            !children.some(
              (c: Node) =>
                c.type === 'JSXElement' &&
                tag(c.openingElement) === 'title' &&
                c.children.length
            )
          )
            report(open)
        },
      })
    ),
    'use-anchor-content': rule(
      'Give the link content that screen readers can read.',
      (report) => ({
        JSXElement({ openingElement: open, children, parent }) {
          // In <Button render={<a href="/" />}>Home</Button> the link gets its content from the button.
          if (tag(open) !== 'a' || parent.parent?.name?.name === 'render')
            return
          if (
            isHidden(open) ||
            (children.every(isBlank) &&
              !hasSpread(open) &&
              !attribute(open, 'children') &&
              !attribute(open, 'dangerouslySetInnerHTML'))
          )
            report(open)
        },
      })
    ),
    'use-heading-content': rule(
      'Give the heading content that screen readers can read.',
      (report) => ({
        JSXElement({ openingElement: open, children }) {
          if (!/^h[1-6]$/.test(tag(open))) return
          if (
            isHidden(open) ||
            (children.every(isBlank) &&
              !hasSpread(open) &&
              !attribute(open, 'aria-label') &&
              !attribute(open, 'aria-labelledby') &&
              !attribute(open, 'children') &&
              !attribute(open, 'dangerouslySetInnerHTML'))
          )
            report(open)
        },
      })
    ),
    'use-focusable-interactive': rule(
      'An element with an interactive role needs a tabIndex.',
      (report) => ({
        JSXOpeningElement(open) {
          if (
            tag(open) &&
            !FOCUSABLE_TAG.test(tag(open)) &&
            FOCUSABLE_ROLE.test(value(attribute(open, 'role'))) &&
            !attribute(open, 'tabIndex')
          )
            report(open)
        },
      })
    ),
    'use-semantic-elements': rule(
      'Use the HTML element that has this role instead.',
      (report) => ({
        JSXOpeningElement(open) {
          const role = attribute(open, 'role')
          if (
            role &&
            tag(open) &&
            TAG_ROLE.test(value(role)) &&
            NATIVE_ROLE[tag(open)] !== value(role)
          )
            report(role)
        },
      })
    ),
    'use-button-type': rule(
      'Add type="button", or type="submit" if it submits a form.',
      (report, context) => ({
        JSXOpeningElement(open) {
          if (tag(open) !== 'button') return
          const type = attribute(open, 'type')
          if (
            type
              ? [true, null].includes(value(type)) ||
                (typeof value(type) === 'string' &&
                  !/^(button|submit|reset)$/.test(value(type)))
              : !hasSpread(open)
          )
            report(open)
        },
        'CallExpression[arguments.0.value="button"]'(node) {
          const { callee } = node
          const isReact =
            callee.name === 'createElement'
              ? variable(context, callee)?.defs[0]?.parent?.source?.value ===
                'react'
              : callee.object?.name === 'React' &&
                callee.property.name === 'createElement'
          if (!isReact) return
          if (
            !node.arguments[1]?.properties?.some(
              (p: Node) => p.key?.name === 'type'
            )
          )
            report(node)
        },
      })
    ),
    'no-label-without-control': rule(
      'Tie the label to a form control, and give it text.',
      (report) => ({
        JSXElement({ openingElement: open, children }) {
          if (tag(open) !== 'label') return
          let control = !!(attribute(open, 'htmlFor') ?? attribute(open, 'for'))
          let text = !!(
            attribute(open, 'aria-label') ?? attribute(open, 'aria-labelledby')
          )
          const visit = (child: Node): void => {
            if (child.type === 'JSXText') text = true
            if (child.type === 'JSXExpressionContainer')
              text ||= child.expression.type !== 'JSXEmptyExpression'
            const el = child.openingElement
            if (el) {
              control ||=
                /^(button|input|meter|output|progress|select|textarea)$/.test(
                  tag(el)
                )
              text ||= !!(
                attribute(el, 'alt') ??
                attribute(el, 'aria-label') ??
                attribute(el, 'aria-labelledby')
              )
            }
            child.children?.forEach(visit)
          }
          children.forEach(visit)
          if (!control || !text) report(open)
        },
      })
    ),
    'no-static-element-interactions': rule(
      'This element has handlers but no role. Use a <button>, or give it a role.',
      (report) => ({
        JSXOpeningElement(open) {
          const role = value(attribute(open, 'role'))
          if (
            !tag(open) ||
            tag(open).includes('-') ||
            (role && typeof role === 'string' && role !== 'presentation') ||
            isHidden(open)
          )
            return
          const hasRole =
            OWN_ROLE.test(tag(open)) ||
            (tag(open) === 'a' && attribute(open, 'href')) ||
            (tag(open) === 'section' && attribute(open, 'aria-label'))
          const handles = open.attributes.some(
            (a: Node) =>
              HANDLER.test(a.name?.name) &&
              value(a) !== null &&
              value(a)?.name !== 'undefined'
          )
          if (handles && (role === 'presentation' || !hasRole)) report(open)
        },
      })
    ),
    'no-positive-tabindex': ban(
      'Use tabIndex 0 or -1.',
      'CallExpression[callee.object.name="React"][callee.property.name="createElement"] > ObjectExpression > Property[key.name="tabIndex"][value.value>0]'
    ),
    'no-blank-target': ban(
      'Add rel="noopener" to a link that opens a new tab.',
      'JSXOpeningElement[name.name="a"]:has(> JSXAttribute[name.name="target"][value.value="_blank"]):has(> JSXAttribute[name.name="href"][value.value=/^(?!https?:|\\u002F\\u002F)/]):not(:has(> JSXAttribute[name.name="rel"])):not(:has(> JSXSpreadAttribute))'
    ),

    // React
    'no-array-index-key': rule(
      'Use a stable id as the key, not the index.',
      (report, context) => ({
        'JSXAttribute[name.name="key"] > JSXExpressionContainer'({
          expression: e,
        }) {
          const ids =
            e.type === 'TemplateLiteral'
              ? e.expressions
              : e.type === 'BinaryExpression'
                ? [e.left, e.right]
                : [e]
          for (const id of ids) {
            const fn = ownerOfParam(context, id, 1)
            if (
              fn?.parent.type === 'CallExpression' &&
              fn.parent.callee.object?.name === 'Array' &&
              fn.parent.callee.property.name === 'from'
            )
              report(id)
          }
        },
        'CallExpression[callee.property.name="cloneElement"] > ObjectExpression > Property[key.name="key"]'({
          value: id,
        }) {
          if (ownerOfParam(context, id, 1)?.parent.type === 'CallExpression')
            report(id)
        },
      })
    ),
    'use-jsx-key': rule(
      'Add a key to the element this callback returns.',
      (report, context) => ({
        ReturnStatement({ argument, parent }) {
          const viaVariable = argument?.type === 'Identifier'
          const jsx = viaVariable
            ? variable(context, argument)?.defs[0]?.node.init
            : argument
          if (
            jsx?.type !== 'JSXElement' ||
            attribute(jsx.openingElement, 'key') ||
            !(viaVariable || parent.type === 'SwitchCase')
          )
            return
          const fn = enclosing(argument, isFunction)
          if (
            fn?.parent.type === 'CallExpression' &&
            fn.parent.arguments[0] === fn &&
            /^(map|flatMap)$/.test(fn.parent.callee.property?.name)
          )
            report(jsx.openingElement)
        },
      })
    ),
    'use-exhaustive-dependencies': rule(
      'The effect does not need this dependency.',
      (report, context) => ({
        CallExpression({ callee, arguments: [fn, deps] }) {
          if (
            !EFFECT.test(callee.property?.name ?? callee.name) ||
            deps?.type !== 'ArrayExpression' ||
            !fn ||
            !isFunction(fn)
          )
            return
          // The code without its comments and strings: a name in one of those is not a use.
          const code = (node: Node): Node[] =>
            context.sourceCode
              .getTokens(node)
              .filter((t: Node) => t.type !== 'String' && t.type !== 'JSXText')
          const text = (node: Node): string =>
            code(node)
              .map((t) => t.value)
              .join(' ')
              .replaceAll('?.', '.')
              .replace(/\s*\.\s*/g, '.')
          const body = text(fn)
          for (const dep of deps.elements) {
            let root = dep
            while (
              root?.type === 'MemberExpression' ||
              root?.type === 'ChainExpression'
            )
              root = root.expression ?? root.object
            if (root?.type !== 'Identifier') continue
            const used = new RegExp(
              `(?<![\\w$]|(?<!\\.\\.)\\.)${text(dep).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`
            ).test(body)
            if (!used) report(dep)
            else if (dep === root) {
              const def = variable(context, root)?.defs[0]
              const init =
                def?.type === 'Variable' && def.parent.kind === 'const'
                  ? def.node.init
                  : undefined
              const hook =
                init?.type === 'CallExpression' &&
                (init.callee.property?.name ?? init.callee.name)
              const isSetter =
                /^use(State|Reducer|Transition)$/.test(hook) &&
                def.node.id.elements?.[hook === 'useTransition' ? 0 : 1]
                  ?.name === root.name
              if (isSetter || hook === 'useRef' || init?.type === 'Literal')
                report(
                  dep,
                  'This value never changes, so the effect does not need it as a dependency.'
                )
            }
          }
        },
        // The built-in rule does not see that <Item /> reads the variable `Item`.
        'JSXOpeningElement > JSXIdentifier.name[name=/^[A-Z]/]'(id) {
          const call = enclosing(
            id,
            (n) =>
              n.type === 'CallExpression' &&
              HOOK_WITH_DEPS.test(n.callee.property?.name ?? n.callee.name)
          )
          const [fn, deps] = call?.arguments ?? []
          const def =
            deps?.type === 'ArrayExpression' && variable(context, id)?.defs[0]
          const component = def && enclosing(call, isFunction)
          if (
            !component ||
            !(
              def.node.range[0] > component.range[0] &&
              def.node.range[0] < fn.range[0]
            ) ||
            deps.elements.some((d: Node) => d?.name === id.name)
          )
            return
          report(id, `Add ${id.name} to the dependencies.`)
        },
      })
    ),
    'no-component-hook-factories': rule(
      'Define components and hooks at the top level of the file.',
      (report) => {
        const check = (node: Node): void => {
          const wrapped =
            node.parent.type === 'CallExpression' &&
            /^(memo|forwardRef)$/.test(
              node.parent.callee.property?.name ?? node.parent.callee.name
            )
          const name = nameOf(wrapped ? node.parent : node)
          if (
            !/^([A-Z]|use[A-Z])/.test(name) ||
            (node.type.startsWith('Class') &&
              !/Component$/.test(
                node.superClass?.property?.name ?? node.superClass?.name
              ))
          )
            return
          let outer = enclosing(
            node,
            (n) => isFunction(n) || n.type.startsWith('Class')
          )
          if (
            !outer ||
            outer.type.startsWith('Class') ||
            outer.parent.method ||
            outer.parent.type === 'MethodDefinition'
          )
            return
          // A higher-order component takes the component to wrap as a parameter.
          for (; outer; outer = enclosing(outer, isFunction))
            if (outer.params.some((p: Node) => /^[A-Z]/.test(p.name))) return
          report(node)
        }
        return {
          FunctionDeclaration: check,
          FunctionExpression: check,
          ArrowFunctionExpression: check,
          ClassDeclaration: check,
          ClassExpression: check,
        }
      }
    ),
    'use-react-async-server-function': rule(
      'A function marked "use server" must be async.',
      (report, context) => {
        const isServerFile = context.sourceCode.ast.body.some((n: Node) =>
          isDirective(n, 'use server')
        )
        const exported = new Set(
          context.sourceCode.ast.body.flatMap(
            (n: Node) => n.specifiers?.map((s: Node) => s.local?.name) ?? []
          )
        )
        return {
          ':function'(fn) {
            const outer =
              fn.parent.type === 'VariableDeclarator'
                ? fn.parent.parent.parent
                : fn.parent
            const isExported =
              isServerFile &&
              (/^Export/.test(outer.type) ||
                (outer.type === 'Program' && exported.has(nameOf(fn))))
            if (
              !fn.async &&
              (isExported ||
                directives(fn).some((n) => isDirective(n, 'use server')))
            )
              report(fn)
          },
        }
      }
    ),
    'no-comment-text': ban(
      'This comment is shown as text. Write {/* ... */}.',
      'JSXText[value=/(?<!:)\\u002F\\u002F|(^|\\s)\\u002F\\*[^]*?\\*\\u002F/]'
    ),
    'no-suspicious-semicolon-in-jsx': ban(
      'This semicolon is shown as text.',
      'JSXText[value=/^;\\r?\\n/]'
    ),
    'no-jsx-namespace': ban(
      'React does not support namespaced elements.',
      'JSXOpeningElement > JSXNamespacedName'
    ),
    'no-dangerously-set-inner-html': ban(
      'Setting HTML from code can run injected scripts.',
      'CallExpression[callee.object.name="React"][callee.property.name="createElement"] > ObjectExpression > Property[key.name="dangerouslySetInnerHTML"]',
      'CallExpression[callee.name="createElement"] > ObjectExpression > Property[key.name="dangerouslySetInnerHTML"]'
    ),

    'no-void-elements-with-children': ban(
      'This element cannot have children.',
      'CallExpression[callee.object.name="React"][callee.property.name="createElement"][arguments.length>2][arguments.0.value=/^(area|base|br|col|embed|hr|img|input|keygen|link|menuitem|meta|param|source|track|wbr)$/]'
    ),
    'no-useless-fragments': rule('This fragment is not needed.', (report) => {
      const check = (node: Node): void => {
        const kidsOf = (n: Node): Node[] =>
          n.children.filter(
            (c: Node) =>
              c.type !== 'JSXText' || c.value.trim() || !c.value.includes('\n')
          )
        const kids = kidsOf(node)
        const [kid] = kids
        const { type } = node.parent
        const isValue =
          /^(ExpressionStatement|ReturnStatement|CallExpression|AssignmentExpression|JSXExpressionContainer|ArrayExpression|LogicalExpression|ConditionalExpression|ExportDefaultDeclaration|TSAsExpression)$/.test(
            type
          )
        if (type === 'JSXElement' || type === 'JSXFragment') {
          if (
            kids.length !== 1 ||
            kid.type !== 'JSXText' ||
            kidsOf(node.parent).length > 1
          )
            report(node)
          return
        }
        if (!isValue || kids.length > 1 || kid?.type === 'JSXText') return
        if (
          kid?.type !== 'JSXExpressionContainer' ||
          !/^(ReturnStatement|LogicalExpression)$/.test(type)
        )
          report(node)
      }
      return {
        JSXFragment: check,
        JSXElement(node) {
          const { name, attributes } = node.openingElement
          if (
            !attributes.length &&
            (name.name === 'Fragment' || name.property?.name === 'Fragment')
          )
            check(node)
        },
      }
    }),

    'no-script-url': ban(
      'A javascript: address runs text as code.',
      'JSXAttribute[name.name="href"] Literal[value=/^javascript:/i]',
      'JSXAttribute[name.name="href"] TemplateElement[value.raw=/^javascript:/i]',
      'CallExpression[callee.object.name="React"][callee.property.name="createElement"] > ObjectExpression > Property[key.name="href"][value.value=/^javascript:/i]'
    ),
    'use-hook-at-top-level': rule(
      'Call hooks at the top of a component, not in a branch, a loop or a try block.',
      (report) => ({
        CallExpression(node) {
          const { callee } = node
          // The built-in rule knows useX() and React.useX(), but not hooks on an object, such as api.posts.useQuery().
          const onObject =
            callee.type === 'MemberExpression' &&
            callee.object.name !== 'React' &&
            /^use[A-Z]/.test(callee.property.name) &&
            callee.property.name !== 'useProgram'
          if (!onObject && !/^use[A-Z]/.test(callee.name)) return
          for (
            let child = node, n = node.parent;
            n && !isFunction(n);
            child = n, n = n.parent
          ) {
            if (/^(For|ForIn|ForOf|While|DoWhile|Try)Statement$/.test(n.type))
              return report(node)
            if (!onObject) continue
            const isBranch = /^(IfStatement|ConditionalExpression)$/.test(
              n.type
            )
              ? n.test !== child
              : n.type === 'LogicalExpression'
                ? n.right === child
                : n.type === 'SwitchCase'
            const isAfterExit =
              n.type === 'BlockStatement' &&
              n.body
                .slice(0, n.body.indexOf(child))
                .some(
                  (s: Node) =>
                    s.type === 'IfStatement' &&
                    (exits(s.consequent) || exits(s.alternate))
                )
            if (isBranch || isAfterExit) return report(node)
          }
        },
      })
    ),

    // Types and modules
    'use-consistent-array-type': rule(
      'Write T[] instead of Array<T>.',
      (report) => ({
        'TSTypeReference[typeName.name=/^(Readonly)?Array$/]'(node) {
          const [item] =
            (node.typeArguments ?? node.typeParameters)?.params ?? []
          // Array<...> reads better around these.
          if (
            item &&
            !/^TS(Function|Constructor|Union|Intersection|Conditional|Mapped)Type$|^TSTypeLiteral$|^TSTypeOperator$/.test(
              item.type
            )
          )
            report(node)
        },
      })
    ),
    'no-confusing-void-type': rule(
      'void only makes sense as a return type or a type argument.',
      (report) => ({
        TSVoidKeyword(node) {
          const isReturn = (n: Node): boolean =>
            n.parent.type === 'TSTypeAnnotation' &&
            n.parent.parent.returnType === n.parent
          const { type } = node.parent
          const isThis =
            node.parent.parent.type === 'Identifier' &&
            node.parent.parent.name === 'this'
          const besidePromise =
            type === 'TSUnionType' &&
            node.parent.types.some((t: Node) =>
              (t.typeArguments ?? t.typeParameters)?.params.some(
                (p: Node) => p.type === 'TSVoidKeyword'
              )
            )
          if (
            !isReturn(node) &&
            !isThis &&
            !besidePromise &&
            !/^TSTypeParameter(Instantiation)?$/.test(type) &&
            !(type === 'TSConditionalType' && node.parent.extendsType === node)
          )
            report(node)
        },
      })
    ),
    'no-redeclare': rule(
      'This name is already declared.',
      (report, context) => ({
        'Program:exit'() {
          const visit = (scope: Node): void => {
            for (const v of scope.variables) {
              const defs = v.defs.filter(
                (d: Node) => d.node.type !== 'TSDeclareFunction'
              )
              const count = (test: RegExp): number =>
                defs.filter((d: Node) => test.test(d.node.type)).length
              const types = count(/^TS(TypeAlias|Interface)Declaration$/)
              const merges =
                count(
                  /^(TSInterface|TSModule|TSEnum|Class|Function)Declaration$/
                ) === defs.length &&
                count(/^TS(Interface|Module)Declaration$/) >= defs.length - 1
              // `const User = z.object(...)` and `type User = z.infer<typeof User>` share a name on purpose.
              const isPair =
                defs.length === 2 &&
                types === 1 &&
                count(/^(VariableDeclarator|FunctionDeclaration)$/) === 1
              if (defs.length > 1 && !merges && !isPair)
                report(defs[1].name, `"${v.name}" is already declared.`)
            }
            scope.childScopes.forEach(visit)
          }
          visit(context.sourceCode.scopeManager.globalScope)
        },
      })
    ),
    'use-export-type': ban(
      'Every name here is a type: write `export type { ... }`.',
      'ExportNamedDeclaration[exportKind!="type"]:has(> ExportSpecifier):not(:has(> ExportSpecifier[exportKind!="type"]))'
    ),
    'no-implicit-any-let': rule(
      'Give the variable a type or a value.',
      (report, context) => ({
        VariableDeclarator(node) {
          if (
            /\.[cm]?tsx?$/.test(context.filename) &&
            !/\.d\.[cm]?ts$/.test(context.filename) &&
            !node.init &&
            node.id.type === 'Identifier' &&
            !node.id.typeAnnotation &&
            !/^For(In|Of)/.test(node.parent.parent.type)
          )
            report(node)
        },
      })
    ),
    'no-void-type-return': rule(
      'A function that returns void cannot return a value.',
      (report) => ({
        ReturnStatement(node) {
          const fn = enclosing(node, isFunction)
          if (
            node.argument &&
            node.argument.operator !== 'void' &&
            fn?.returnType?.typeAnnotation.type === 'TSVoidKeyword'
          )
            report(node)
        },
      })
    ),
    'no-non-null-asserted-optional-chain': rule(
      '`?.` can give undefined, which `!` then hides.',
      (report) => ({
        TSNonNullExpression(node) {
          let n = node.expression
          while (n && n.type !== 'TSNonNullExpression') {
            if (n.optional) return report(node)
            n =
              n.type === 'ChainExpression'
                ? n.expression
                : n.type === 'CallExpression'
                  ? n.callee
                  : n.object
          }
        },
      })
    ),
    'use-array-literals': ban(
      'Use an array literal.',
      ':matches(NewExpression, CallExpression)[callee.name="Array"][arguments.length!=1]',
      ':matches(NewExpression, CallExpression)[callee.name="Array"] > SpreadElement'
    ),
    'no-dynamic-namespace-import-access': rule(
      'Name the export you need, so the bundler can drop the rest.',
      (report, context) => ({
        'MemberExpression[computed=true][object.type="Identifier"]'(node) {
          if (
            variable(context, node.object)?.defs[0]?.node.type ===
            'ImportNamespaceSpecifier'
          )
            report(node)
        },
      })
    ),
    'no-shadow-restricted-names': rule(
      'This name hides a built-in.',
      (report, context) => ({
        'Program:exit'() {
          const visit = (scope: Node): void => {
            for (const v of scope.variables) {
              const def = v.defs[0]
              if (
                def &&
                RESTRICTED.has(v.name) &&
                !/^(TSInterface|TSTypeAlias|TSModule|TSTypeParameter)/.test(
                  def.node.type
                )
              )
                report(def.name, `"${v.name}" hides the built-in ${v.name}.`)
            }
            scope.childScopes.forEach(visit)
          }
          visit(context.sourceCode.scopeManager.globalScope)
        },
      })
    ),
    'no-redundant-use-strict': rule(
      'This code is already in strict mode.',
      (report, context) => ({
        'ExpressionStatement[expression.value="use strict"]'(node) {
          const isOn = (body: Node[]): boolean =>
            body.some(
              (n) => isDirective(n, 'use strict') && n.range[0] < node.range[0]
            )
          let n = node.parent
          let strict =
            context.sourceCode.ast.sourceType === 'module' &&
            !/\.c[jt]s$/.test(context.filename)
          for (; n && !strict; n = n.parent)
            strict =
              n.type.startsWith('Class') ||
              isOn(
                n.type === 'Program'
                  ? n.body
                  : isFunction(n)
                    ? directives(n)
                    : []
              )
          if (strict) report(node)
        },
      })
    ),
    'no-exports-in-test': rule(
      'Move what other files need out of the test file.',
      (report) => {
        let isTest = false
        const found: Node[] = []
        const add = (node: Node): void => void found.push(node)
        return {
          'CallExpression[callee.name=/^(describe|it|test)$/], CallExpression[callee.object.name=/^(describe|it|test)$/]':
            () => {
              isTest = true
            },
          'ExportNamedDeclaration, ExportDefaultDeclaration, ExportAllDeclaration, AssignmentExpression[left.object.name="module"][left.property.name="exports"]':
            add,
          'Program:exit': () => {
            if (isTest) for (const node of found) report(node)
          },
        }
      }
    ),

    // Plain JavaScript
    'use-optional-chain': rule(
      'Use an optional chain (a?.b).',
      (report, context) => {
        const text = (node: Node): string =>
          context.sourceCode
            .getText(node)
            .replaceAll('?.', '.')
            .replace(/\s+/g, '')
        const isChain = (node: Node): boolean => {
          if (node?.type === 'ChainExpression') return isChain(node.expression)
          if (node?.type === 'MemberExpression') return isChain(node.object)
          return node?.type === 'CallExpression'
            ? isChain(node.callee)
            : /^(Identifier|ThisExpression)$/.test(node?.type)
        }
        const isNullish = (node: Node): boolean =>
          node.raw === 'null' ||
          node.name === 'undefined' ||
          node.value === 'undefined'
        /** `x` in x, x !== null, null != x and typeof x !== 'undefined'. */
        const guarded = (node: Node): Node => {
          if (node.type !== 'BinaryExpression') return node
          if (!/^!==?$/.test(node.operator)) return
          const x = isNullish(node.right)
            ? node.left
            : isNullish(node.left)
              ? node.right
              : undefined
          if (x?.operator !== 'typeof') return x
          // `typeof window` also covers a name that does not exist at all, which a chain does not.
          return x.argument.type === 'Identifier' &&
            !variable(context, x.argument)?.defs.length
            ? undefined
            : x.argument
        }
        /** `typeof navigator !== 'undefined' && navigator.share && navigator.share()` asks whether the browser has something. */
        const isFeatureTest = (first: Node, use: Node): boolean => {
          while (first.type === 'LogicalExpression') first = first.left
          return (
            first.type === 'BinaryExpression' &&
            first.left.operator === 'typeof' &&
            !guarded(first) &&
            text(use).startsWith(text(first.left.argument))
          )
        }
        const extendsChain = (use: Node, guard: Node): boolean =>
          isChain(guard) &&
          isChain(use) &&
          !/\+\+|--|[^=!<>]=[^=]/.test(text(guard)) &&
          text(use).startsWith(text(guard)) &&
          /^[.([]/.test(text(use).slice(text(guard).length))
        const isPair = ({ operator, left, right }: Node): boolean => {
          const last =
            left.type === 'LogicalExpression' && left.operator === operator
              ? left.right
              : left
          if (operator === '&&')
            return (
              extendsChain(right, guarded(last)) && !isFeatureTest(left, right)
            )
          if (operator !== '||' || last.operator !== '!') return false
          const isText = (n: Node): boolean =>
            (n.type === 'Literal' && n.raw !== 'null') ||
            (n.type === 'TemplateLiteral' && !n.expressions.length)
          const compared = !/^!==?$/.test(right.operator)
            ? undefined
            : isText(right.right)
              ? right.left
              : isText(right.left)
                ? right.right
                : undefined
          const use = right.operator === '!' ? right.argument : compared
          return extendsChain(use, last.argument)
        }
        return {
          LogicalExpression(node) {
            const next =
              node.parent.type === 'LogicalExpression' &&
              node.parent.left === node &&
              node.parent.operator === node.operator
            if (isPair(node) && !(next && isPair(node.parent))) report(node)
          },
          'MemberExpression > LogicalExpression.object[operator=/^(\\|\\||\\?\\?)$/] > ObjectExpression.right[properties.length=0]':
            (node) => report(node.parent),
        }
      }
    ),
    'use-getter-return': rule('A getter must return a value.', (report) => ({
      'ReturnStatement[argument=null]'(node) {
        if (enclosing(node, isFunction)?.parent.kind === 'get') report(node)
      },
    })),
    'no-this-alias': ban(
      'An arrow function keeps `this`, so it needs no copy.',
      'VariableDeclarator[id.type="Identifier"] > ThisExpression.init'
    ),
    'no-assign-in-expressions': rule(
      'Assign in a statement of its own. Did you mean `===`?',
      (report) => ({
        AssignmentExpression(node) {
          let child = node
          while (/^(Assignment|Sequence)Expression$/.test(child.parent.type))
            child = child.parent
          const { type, body, init, update } = child.parent
          const isStatement =
            type === 'ExpressionStatement' ||
            (type === 'ArrowFunctionExpression' && body === child) ||
            (type === 'ForStatement' && (init === child || update === child))
          // `a = b = 1` is one problem, not two.
          if (!isStatement && node.parent.type !== 'AssignmentExpression')
            report(node)
        },
      })
    ),
    'use-arrow-function': rule('Use an arrow function.', (report) => {
      const stack: boolean[] = []
      const uses = (): void => {
        if (stack.length) stack[stack.length - 1] = true
      }
      const enter = (): void => void stack.push(false)
      return {
        FunctionDeclaration: enter,
        'FunctionDeclaration:exit': () => void stack.pop(),
        FunctionExpression: enter,
        'FunctionExpression:exit'(node) {
          const { type, method, kind, callee } = node.parent
          const isMethod =
            type === 'MethodDefinition' ||
            type === 'TSAbstractMethodDefinition' ||
            (type === 'Property' && (method || kind !== 'init'))
          if (
            !stack.pop() &&
            !node.id &&
            !node.generator &&
            !isMethod &&
            !(type === 'NewExpression' && callee === node) &&
            node.params[0]?.name !== 'this'
          )
            report(node)
        },
        ThisExpression: uses,
        MetaProperty: uses,
        'Identifier[name="arguments"]': uses,
      }
    }),
    'no-this-in-static': rule(
      'Use the class name instead of `this` or `super` in a static member.',
      (report) => ({
        'ThisExpression, Super'(node) {
          const owner = enclosing(
            node,
            (n) =>
              n.type === 'StaticBlock' ||
              n.type === 'PropertyDefinition' ||
              (isFunction(n) && n.type !== 'ArrowFunctionExpression')
          )
          const isStatic =
            owner?.type === 'StaticBlock' ||
            (owner?.parent.type === 'MethodDefinition' && owner.parent.static)
          if (isStatic && node.parent.type !== 'NewExpression') report(node)
        },
      })
    ),
    'no-useless-else': rule(
      'The `if` branch always leaves, so the `else` is not needed.',
      (report) => ({
        IfStatement(node) {
          if (
            node.alternate &&
            exits(node.consequent) &&
            !(
              node.parent.type === 'IfStatement' &&
              node.parent.alternate === node
            )
          )
            report(node.alternate)
        },
      })
    ),
    'no-useless-continue': rule(
      'The loop continues here anyway.',
      (report) => ({
        ContinueStatement(node) {
          let child = node
          let label = ''
          for (let n = node.parent; n; child = n, n = n.parent) {
            if (n.type === 'BlockStatement' && n.body.at(-1) !== child) return
            if (n.type === 'LabeledStatement') label = n.label.name
            if (/^(For|While|DoWhile)/.test(n.type)) {
              if (
                !node.label ||
                (n.parent.type === 'LabeledStatement' &&
                  n.parent.label.name === node.label.name)
              )
                report(node)
              return
            }
            if (
              !/^(Block|If|Try|Labeled)Statement$|^CatchClause$/.test(n.type) ||
              (label && label === node.label?.name)
            )
              return
          }
        },
      })
    ),
    'no-useless-switch-case': rule(
      'This case does the same as `default`.',
      (report) => ({
        SwitchStatement({ cases }) {
          const at = cases.findIndex((c: Node) => !c.test)
          if (at < 0) return
          for (let i = at - 1; i >= 0 && !cases[i].consequent.length; i--)
            report(cases[i])
          for (
            let i = at;
            i + 1 < cases.length && !cases[i].consequent.length;
            i++
          )
            report(cases[i + 1])
        },
      })
    ),
    'no-accumulating-spread': rule(
      'Copying the accumulator on every step is slow. Change it in place.',
      (report, context) => {
        const check = (id: Node, node: Node): void => {
          const fn = ownerOfParam(context, id, 0)
          if (
            fn?.parent.type === 'CallExpression' &&
            fn.parent.arguments[0] === fn &&
            /^reduce(Right)?$/.test(fn.parent.callee.property?.name)
          )
            report(node)
        }
        return {
          SpreadElement: (node) => check(node.argument, node),
          'CallExpression[callee.object.name="Object"][callee.property.name="assign"]'(
            node
          ) {
            for (const arg of node.arguments.slice(1)) check(arg, node)
          },
        }
      }
    ),
    'use-simplified-logic-expression': ban(
      'This expression can be shorter.',
      'LogicalExpression[operator!="??"][left.value=true], LogicalExpression[operator!="??"][left.value=false], LogicalExpression[operator="??"][left.raw="null"]',
      ':matches(IfStatement, WhileStatement, DoWhileStatement, ConditionalExpression) > LogicalExpression.test[right.raw=/^(true|false)$/]',
      'UnaryExpression[operator="!"] > LogicalExpression[right.raw=/^(true|false)$/]',
      'LogicalExpression[operator!="??"][left.type="UnaryExpression"][left.operator="!"][left.argument.operator!="!"][right.type="UnaryExpression"][right.operator="!"][right.argument.operator!="!"]'
    ),
    'no-string-case-mismatch': rule(
      'The text can never equal this, because its case was changed.',
      (report) => {
        const check = (call: Node, text: Node): void => {
          const c = call?.type === 'ChainExpression' ? call.expression : call
          const name =
            c?.type === 'CallExpression' &&
            (c.callee.property?.name ?? c.callee.property?.value)
          const raw = isString(text)
            ? text.value
            : text?.type === 'TemplateLiteral' && !text.expressions.length
              ? text.quasis[0].value.cooked
              : undefined
          if (
            raw !== undefined &&
            ((name === 'toLowerCase' && raw !== raw.toLowerCase()) ||
              (name === 'toUpperCase' && raw !== raw.toUpperCase()))
          )
            report(text)
        }
        return {
          'BinaryExpression[operator=/^[!=]==?$/]'(node) {
            check(node.left, node.right)
            check(node.right, node.left)
          },
          SwitchCase: (node) => check(node.parent.discriminant, node.test),
        }
      }
    ),
    'no-precision-loss': rule(
      'JavaScript rounds this number to another one.',
      (report) => ({
        Literal({ value: n, raw, ...node }) {
          if (typeof n !== 'number') return
          const digits = raw.replaceAll('_', '').toLowerCase()
          if (/^(0[xbo]|[\d]+$)/.test(digits)) {
            if (Number.isFinite(n) && BigInt(digits) !== BigInt(n))
              report({ ...node })
            return
          }
          const significant = (s: string): string =>
            s
              .split('e')[0]!
              .replace('.', '')
              .replace(/^0+|0+$/g, '')
          const count = digits
            .split('e')[0]!
            .replace('.', '')
            .replace(/^0+/, '').length
          if (
            !Number.isFinite(n) ||
            (count > 0 &&
              count <= 100 &&
              significant(digits) !== significant(n.toPrecision(count)))
          )
            report({ ...node })
        },
      })
    ),
    'no-useless-string-raw': rule(
      'Without a backslash, String.raw does nothing.',
      (report) => ({
        'TaggedTemplateExpression[tag.object.name="String"][tag.property.name="raw"]'(
          node
        ) {
          if (!node.quasi.quasis.some((q: Node) => q.value.raw.includes('\\')))
            report(node)
        },
      })
    ),
    'use-simple-number-keys': ban(
      'Write the key as a plain decimal number.',
      'Property > Literal.key[raw=/^(0[xob].*|[\\d.]*_.*|\\d+n)$/i]'
    ),
    'use-number-namespace': ban(
      'Use Number.parseInt or Number.parseFloat.',
      'CallExpression > Identifier.arguments[name=/^parse(Int|Float)$/]'
    ),
    'use-dom-node-text-content': ban(
      'Use textContent.',
      'MemberExpression[computed=true][property.value="innerText"]'
    ),
    'use-template': rule('Use one template string.', (report) => ({
      'BinaryExpression[operator="+"]'(node) {
        if (
          node.parent.type === 'BinaryExpression' &&
          node.parent.operator === '+'
        )
          return
        const parts: Node[] = []
        const split = (n: Node): void => {
          if (n.type === 'BinaryExpression' && n.operator === '+') {
            split(n.left)
            split(n.right)
          } else parts.push(n)
        }
        split(node)
        const isText = (n: Node): boolean =>
          isString(n) || (n.type === 'TemplateLiteral' && !n.expressions.length)
        // Text split over several lines to keep them short is fine.
        const isSplit = parts.some(
          (p, i) => i > 0 && p.loc.start.line !== parts[i - 1].loc.end.line
        )
        const isMixed = (test: (n: Node) => boolean): boolean =>
          parts.some(test) && !parts.every(test)
        if (
          !isSplit &&
          (isMixed(isText) ||
            isMixed((n) => isText(n) || n.type === 'TemplateLiteral'))
        )
          report(node)
      },
    })),
    'use-flat-map': rule('Use flatMap().', (report) => ({
      'CallExpression[callee.property.name="flat"]'({
        callee,
        arguments: args,
      }) {
        const map =
          callee.object.type === 'ChainExpression'
            ? callee.object.expression
            : callee.object
        if (
          map.callee?.property?.name === 'map' &&
          map.arguments.length === 1 &&
          (!args.length || args[0].value === 1)
        )
          report(map.callee.property)
      },
    })),
    'no-global-is-nan': rule(
      'isNaN() turns its argument into a number first. Use Number.isNaN().',
      (report, context) => banGlobal('isNaN', report, context)
    ),
    'no-global-is-finite': rule(
      'isFinite() turns its argument into a number first. Use Number.isFinite().',
      (report, context) => banGlobal('isFinite', report, context)
    ),
    'no-invalid-builtin-instantiation': rule(
      'This built-in only works with `new`.',
      (report, context) => ({
        'CallExpression[callee.type="Identifier"]'({ callee }) {
          if (
            NEEDS_NEW.test(callee.name) &&
            !variable(context, callee)?.defs.length
          )
            report(callee)
        },
      })
    ),
    'no-adjacent-spaces-in-regex': ban(
      'Write the number of spaces as {n}.',
      'Literal[regex.pattern=/  [*+?{]/]'
    ),
    'no-empty-character-class-in-regex': ban(
      'Use [\\s\\S] or the s flag to match any character.',
      'Literal[regex.pattern=/\\[\\^\\]/]'
    ),
  },
}
