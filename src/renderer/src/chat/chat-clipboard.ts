import { fromDom } from "hast-util-from-dom"
import { toMdast } from "hast-util-to-mdast"
import { gfmToMarkdown } from "mdast-util-gfm"
import { toMarkdown } from "mdast-util-to-markdown"
import type { ClipboardEvent } from "react"
import { visit } from "unist-util-visit"

const formattingSelector = "b, strong, em, i, s, del, h1, h2, h3, h4, h5, h6, ul, ol, a[href], code, pre, blockquote, table, hr"

function wrapChildren(element: HTMLElement, tag: string) {
  const wrapper = element.ownerDocument.createElement(tag)
  wrapper.append(...element.childNodes)
  element.append(wrapper)
}

function isBold(weight: string) {
  return weight === "bold" || weight === "bolder" || Number(weight) >= 600
}

function styleToTags(root: HTMLElement) {
  for (const element of root.querySelectorAll<HTMLElement>("[style]")) {
    const { fontWeight, fontStyle, textDecorationLine, textDecoration } = element.style
    const strongTag = element.matches("b, strong")

    if (strongTag && fontWeight && !isBold(fontWeight)) {
      element.replaceWith(...element.childNodes)
      continue
    }

    if (isBold(fontWeight) && !element.matches("b, strong, h1, h2, h3, h4, h5, h6, th")) {
      wrapChildren(element, "strong")
    }

    if (fontStyle === "italic" && !element.matches("i, em")) {
      wrapChildren(element, "em")
    }

    if ((textDecorationLine || textDecoration).includes("line-through") && !element.matches("s, del")) {
      wrapChildren(element, "del")
    }
  }
}

function onlyCode(root: HTMLElement) {
  const pre = root.querySelector("pre")

  return !!pre && pre.textContent.trim() === root.textContent.trim()
}

function toMarkdownText(root: HTMLElement) {
  const tree = toMdast(fromDom(root))

  visit(tree, ["list", "listItem"], (node) => {
    if (node.type === "list" || node.type === "listItem") {
      node.spread = false
    }
  })

  return toMarkdown(tree, {
    bullet: "-",
    emphasis: "*",
    strong: "*",
    fences: true,
    listItemIndent: "one",
    rule: "-",
    extensions: [gfmToMarkdown()],
    handlers: { break: () => "\n" },
  }).trim()
}

export function clipboardMarkdown(data: DataTransfer) {
  const html = data.getData("text/html")

  if (!html || data.types.includes("vscode-editor-data")) {
    return undefined
  }

  const body = new DOMParser().parseFromString(html, "text/html").body
  styleToTags(body)

  if (!body.querySelector(formattingSelector) || onlyCode(body)) {
    return undefined
  }

  return toMarkdownText(body) || undefined
}

export function copySelectionAsMarkdown(event: ClipboardEvent<HTMLElement>) {
  const selection = window.getSelection()

  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return
  }

  const range = selection.getRangeAt(0)
  const ancestor = range.commonAncestorContainer
  const element = ancestor instanceof Element ? ancestor : ancestor.parentElement

  if (!event.currentTarget.contains(ancestor) || element?.closest("pre, code")) {
    return
  }

  const container = document.createElement("div")
  container.append(range.cloneContents())
  event.preventDefault()
  event.clipboardData.setData("text/plain", toMarkdownText(container))
  event.clipboardData.setData("text/html", container.innerHTML)
}
