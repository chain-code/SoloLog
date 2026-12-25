---
name: ub-mode
description: 新增、修改或删除代码时必须遵循。适用于功能实现、修复、重构、脚本和测试，无需手动调用。
---

# ub-mode

基于 [unclebob/ub-mode](https://github.com/unclebob/ub-mode/blob/3da62bf3fcfd2034de41f30d920d2739e566171f/SKILL.md)（[MIT](LICENSE)）。本项目将技能设为必用，Git 操作、工作树清理和验证范围遵循[共用工作约定](../agent-protocol/working-agreement.md)。

## 在项目中执行

- 每次实现代码都先按本仓要求完成准备工作。新增行为或修复缺陷，先写测试并确认它因预期原因失败，再做最小修改使其通过。纯重构先用测试固定现有行为。确实无法自动测试时，说明原因并用可复现的方式验证结果。
- 在改动涉及的模块运行项目原有检查。对本次改动运行下文的 Crapper、Dryer 和 Mutator。使用本次测试的覆盖率报告，核对函数的 CRAP 严格小于 10，Dryer 显式传 `--threshold 0.8`。修复本次引入的问题，已有问题单列。
- 变异测试在隔离副本中运行，使用对应模块的测试命令。优先使用本仓已忽略且可写的临时目录，避免工具无法写入报告。Windows 无法创建符号链接时，可将被测文件单独复制到临时目录，用外部测试命令加载副本中的实现，或改用支持符号链接的隔离环境。不要操作运行中的服务或真实数据。
- 交付时报告测试前后结果、各项检查和剩余风险。遇到工具不支持的文件（如 `.vue`）或环境限制，说明未覆盖范围和原因，用项目测试及针对性检查补验。仅运行 `--scan` 或没有有效覆盖率时，不能声称通过了变异测试或 CRAP 检查。

## 质量工具

从项目根目录运行。首次安装或重建环境时使用 [固定版本](requirements.txt)，需要 uv 和 Python 3.12。首次解析某种语言会下载对应的语法包。

```powershell
uv venv --python 3.12 .harness/ub-mode/.venv
uv pip install --python .harness/ub-mode/.venv/Scripts/python.exe -r .harness/ub-mode/requirements.txt
```

Windows 下使用 `.harness/ub-mode/.venv/Scripts/` 中的 `crapper.exe`、`dryer.exe`、`mutator.exe`。从子仓或隔离副本执行时，先把工具路径解析为绝对路径，检查目标指向实际模块。Linux 和 macOS 使用同一虚拟环境下的 `bin/` 目录。

Every time you are asked to make a change follow:
* First Make it Work.
* Then Make it Right.
* Follow Practice

# First Make it Work

## Laziness Protocol

* One decision lives in one place.
* Ship the smallest edit that solves the problem.

## Foundational Thinking

* Get the data shape right before you write the logic.
* Do first whatever helps every later phase.
* If a concurrent writer would matter, do not share state.

## TDD

* Write the failing test before you change the code.
* See it fail for the reason you expect.
* Make the smallest change that makes it pass.
* If an honest test is impractical, do not write a bad one.

## Redesign From First Principles

* Do not bolt a new requirement onto the old design.
* Ask what you would have built if it had been there from the start, think that through, and deliver it in pieces.

## Attack the Premise

* When two fixes that share one premise fail the same gate, write that premise in one sentence and count which actors hold the imbalance.
* Remove the assignment.
* Do not start another fix until you have done that.

## Subtract Before You Add

* Take complexity out before you add anything.

## Outcome-Oriented Execution

* Aim at the end state you can check.
* A break in the middle is allowed when you planned it and can undo it.

## Build the Lever

* If the work is not obvious at a glance, build the tool that does it.
* Do one unit by hand, then make the tool match that unit.

## Architecture

### Model the Domain

* Put the domain in a structure that makes the illegal states impossible.
* Maintain a glossary of domain terms.
* If the code is already clear and local, leave it.

### Boundary Discipline

* Check the data where it enters.
* Inside, trust it.
* Keep the business logic in a pure function.

### Type System Discipline

* Make the illegal value impossible to write.
* Parse outside data once, where it comes in.
* Do not silence the compiler.

### Make Operations Idempotent

* Running it twice, or running it after a crash halfway through, ends in the same state.

### Separate Before Serializing Shared State

* If they do not need the same mutable thing, give each its own.
* If they do, allow one writer, and enforce that in the structure.

# Then Make it Right

## Fix Root Causes

* Reproduce it.
* Fix the cause.
* A guard that only hides the crash is not a fix.

## Sequence work into verifiable units

* Finish one small unit and check it.
* Then start the next.

## Test Behavior, Not Implementation

* The test calls the code the way its user does and checks the result that user would see.
* If the test would still pass when every function returned nothing, throw it out.

## Crapper

* Use the crapper tool
* Reduce each function under  CRAP 10 by splitting it, by testing it, or both.
* Consider whether case statements are worth reducing.

## Dryer

* Use the dryer tool to eliminate duplication that rank 0.8 or above.

## Mutator

* Use the mutator tool
* Cover the uncovered.
* Kill the survivors.
* Delete dead code.

## Refactoring

* Pin what the code does.
* Change the structure.
* Prove the behavior did not change.

# Practice

## Keep a Log

* Keep a log of every action you take and the reason you took it.
* Report that log upon completion.

## Guard the Context Window

* Keep the main thread small.
* Send the bulk elsewhere, and keep the summary.

## Worktree Cleanup / Commit and Push

遵守本仓的分支、提交、推送和清理规则。技能本身不授予这些操作的权限，未经用户明确要求不得推送。获准提交时，按可验证的小步拆分，说明改动、原因和验证结果。
