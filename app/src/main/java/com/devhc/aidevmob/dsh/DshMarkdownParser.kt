package com.devhc.aidevmob.dsh

import org.commonmark.ext.gfm.strikethrough.Strikethrough
import org.commonmark.ext.gfm.strikethrough.StrikethroughExtension
import org.commonmark.ext.gfm.tables.TableBlock
import org.commonmark.ext.gfm.tables.TableCell
import org.commonmark.ext.gfm.tables.TableRow
import org.commonmark.ext.gfm.tables.TablesExtension
import org.commonmark.node.AbstractVisitor
import org.commonmark.node.BlockQuote
import org.commonmark.node.BulletList
import org.commonmark.node.Code
import org.commonmark.node.CustomNode
import org.commonmark.node.Emphasis
import org.commonmark.node.FencedCodeBlock
import org.commonmark.node.Heading
import org.commonmark.node.IndentedCodeBlock
import org.commonmark.node.Link
import org.commonmark.node.ListItem
import org.commonmark.node.Node
import org.commonmark.node.OrderedList
import org.commonmark.node.StrongEmphasis
import org.commonmark.node.Text
import org.commonmark.parser.Parser

/**
 * Pure-JVM CommonMark + GFM parser helper shared between the Android UI (for extracting fenced
 * code blocks from assistant replies) and unit tests (for verifying GFM table, task-list,
 * code-block, link, and snake_case emphasis semantics).
 */
object DshMarkdownParser {

    data class CodeBlockEntry(
        val language: String,
        val code: String
    )

    data class FeatureSummary(
        val headingCount: Int,
        val tableCount: Int,
        val tableRowCount: Int,
        val tableCellCount: Int,
        val taskListCount: Int,
        val checkedTaskCount: Int,
        val codeBlockCount: Int,
        val inlineCodeCount: Int,
        val linkCount: Int,
        val emphasisCount: Int,
        val strongEmphasisCount: Int,
        val strikethroughCount: Int,
        val blockQuoteCount: Int,
        val listCount: Int,
        val plainText: String
    )

    private val parser: Parser = Parser.builder()
        .extensions(
            listOf(
                TablesExtension.create(),
                StrikethroughExtension.create()
            )
        )
        .build()

    private val TASK_MARKER = Regex("^\\[([xX ])]\\s+.*")

    fun parse(markdown: String): Node = parser.parse(markdown)

    fun extractCodeBlocks(markdown: String): List<CodeBlockEntry> {
        if (markdown.isBlank()) return emptyList()
        val root = parse(markdown)
        val result = ArrayList<CodeBlockEntry>()
        root.accept(object : AbstractVisitor() {
            override fun visit(fencedCodeBlock: FencedCodeBlock) {
                val lang = fencedCodeBlock.info?.trim()?.substringBefore(' ').orEmpty()
                val body = fencedCodeBlock.literal.orEmpty().trimEnd('\n', '\r')
                if (body.isNotBlank()) {
                    result.add(CodeBlockEntry(language = lang, code = body))
                }
            }

            override fun visit(indentedCodeBlock: IndentedCodeBlock) {
                val body = indentedCodeBlock.literal.orEmpty().trimEnd('\n', '\r')
                if (body.isNotBlank()) {
                    result.add(CodeBlockEntry(language = "", code = body))
                }
            }
        })
        return result
    }

    fun inspectFeatures(markdown: String): FeatureSummary {
        val root = parse(markdown)
        var headings = 0
        var tables = 0
        var tableRows = 0
        var tableCells = 0
        var taskItems = 0
        var checkedTasks = 0
        var codeBlocks = 0
        var inlineCodes = 0
        var links = 0
        var emphasis = 0
        var strongEmphasis = 0
        var strikethroughs = 0
        var blockQuotes = 0
        var lists = 0
        val plain = StringBuilder()

        fun walk(node: Node) {
            when (node) {
                is Heading -> headings++
                is TableBlock -> tables++
                is TableRow -> tableRows++
                is TableCell -> tableCells++
                is FencedCodeBlock -> {
                    codeBlocks++
                    plain.append(node.literal.orEmpty())
                }
                is IndentedCodeBlock -> {
                    codeBlocks++
                    plain.append(node.literal.orEmpty())
                }
                is Code -> {
                    inlineCodes++
                    plain.append(node.literal.orEmpty())
                }
                is Link -> links++
                is Emphasis -> emphasis++
                is StrongEmphasis -> strongEmphasis++
                is Strikethrough -> strikethroughs++
                is BlockQuote -> blockQuotes++
                is BulletList, is OrderedList -> lists++
                is ListItem -> {
                    val firstPara = node.firstChild
                    val firstText = (firstPara?.firstChild as? Text)?.literal.orEmpty()
                    val match = TASK_MARKER.matchEntire(firstText)
                    if (match != null) {
                        taskItems++
                        if (match.groupValues[1].equals("x", ignoreCase = true)) {
                            checkedTasks++
                        }
                    }
                }
                is Text -> plain.append(node.literal.orEmpty())
                is CustomNode -> Unit
            }
            var child = node.firstChild
            while (child != null) {
                walk(child)
                child = child.next
            }
        }

        walk(root)
        return FeatureSummary(
            headingCount = headings,
            tableCount = tables,
            tableRowCount = tableRows,
            tableCellCount = tableCells,
            taskListCount = taskItems,
            checkedTaskCount = checkedTasks,
            codeBlockCount = codeBlocks,
            inlineCodeCount = inlineCodes,
            linkCount = links,
            emphasisCount = emphasis,
            strongEmphasisCount = strongEmphasis,
            strikethroughCount = strikethroughs,
            blockQuoteCount = blockQuotes,
            listCount = lists,
            plainText = plain.toString()
        )
    }
}
