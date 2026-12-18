import {
  buildMetrics,
  generateFounderCommandBrief,
  getNextBestMoneyAction,
  runBotLoop
} from './moneyPrinterCore.js';
import {
  appendExecutiveDecision,
  appendMoneyPrinterEvent,
  loadMoneyPrinterWorkspace,
  writeMoneyPrinterReport
} from './moneyPrinterFileStorage.js';
import { generateAndSaveCodexPrompt } from './moneyPrinterCodexRunner.js';
import {
  addMoneyPrinterOperations,
  buildMoneyPrinterOperationContext,
  executeApprovedMoneyPrinterOperations,
  loadMoneyPrinterOperations
} from './moneyPrinterOperations.js';
import {
  generateConnectorPlanWithModel,
  generateFounderBriefWithModel,
  generateStructuredIdeasWithModel,
  getModelProviderStatus,
  runBotWithModel
} from './moneyPrinterModelProvider.js';
import { updateLearningLedger } from './learningRuntime.js';

// money-printer-daemon MVP: a safe dry-run cycle for future DigitalOcean scheduling.
// External and financial operations remain gated by the operation queue. Learning is
// loaded and applied before planning so repeated failures actually change the next cycle.

function buildLearningDirective(learning = {}) {
  const decision = learning.summary?.nextExperiment || {};
  const progress = learning.ledger?.progress || {};
  const status = [
    `milestone=${progress.milestone || 'pre-revenue'}`,
    `stranger_customers=${Number(progress.stranger_customers || 0)}/${Number(progress.stranger_customer_goal || 10)}`,
    `stalled_cycles=${Number(progress.stalled_cycles || 0)}`,
    `autonomy_level=${Number(progress.autonomy?.level || 0)}`
  ].join(', ');
  if (!decision.should_adapt) {
    return `Learning status: ${status}. Continue the current experiment and measure ${decision.success_metric || 'qualified_leads'}.`;
  }
  return [
    `Learning status: ${status}.`,
    `Change exactly one dimension: ${decision.change_dimension || 'measurement'}.`,
    decision.reason || '',
    `Success metric: ${decision.success_metric || 'qualified_leads'}.`,
    decision.one_variable_rule || ''
  ].filter(Boolean).join(' ');
}

export async function runMoneyPrinterDaemonCycle(options = {}) {
  const rootDir = options.rootDir || process.cwd();
  const command = options.command || 'daemon';
  const botId = options.botId || 'executive-agent';
  const env = options.env || process.env;
  const loaded = await loadMoneyPrinterWorkspace(rootDir);
  const operationQueue = buildMoneyPrinterOperationContext(
    await loadMoneyPrinterOperations(rootDir)
  );

  const learningEvidenceDir = String(
    options.learningEvidenceDir
    || env.MONEY_PRINTER_EVIDENCE_DIR
    || ''
  ).trim();
  const deferLearningObservation = String(
    options.deferLearningObservation
    ?? env.MONEY_PRINTER_DEFER_LEARNING_OBSERVATION
    ?? ''
  ).trim().toLowerCase() === 'true';
  const learning = await updateLearningLedger({
    rootDir,
    evidenceDir: learningEvidenceDir,
    measurement: learningEvidenceDir ? null : {
      observed_at: new Date().toISOString(),
      source: command,
      experiment_id: loaded.state.experiments?.find(experiment => experiment.status === 'running')?.id
        || loaded.state.experiments?.[0]?.id
        || 'daemon-observation',
      note: deferLearningObservation
        ? 'Money Printer wake cycle started; observation deferred to the enclosing business cycle.'
        : 'Money Printer wake cycle started.'
    },
    recordObservation: !deferLearningObservation
  });
  const learningDirective = buildLearningDirective(learning);
  const planningState = {
    ...loaded.state,
    operationQueue,
    learning: learning.summary,
    learningLedger: {
      progress: learning.ledger?.progress || {},
      decision: learning.ledger?.decision || {},
      guardrails: learning.ledger?.guardrails || {}
    },
    businessConfig: {
      ...loaded.state.businessConfig,
      mission: `${loaded.state.businessConfig.mission}\n\nAUTONOMOUS LEARNING DIRECTIVE:\n${learningDirective}`
    }
  };

  // A depleted learning budget must also stop billable model planning, not only connector execution.
  const budgetExhausted = learning.ledger?.progress?.economics?.budget_exhausted !== false;
  const planningOptions = budgetExhausted ? { ...options, ai: false, mock: true } : options;
  const providerStatus = getModelProviderStatus(planningOptions, env);
  const botOutput = planningOptions.ai
    ? await runBotWithModel(botId, planningState, { ...planningOptions, rootDir })
    : runBotLoop(botId, planningState);
  const ideaResult = planningState.ideas.length
    ? { ideas: planningState.ideas, aiMode: 'existing' }
    : await generateStructuredIdeasWithModel(planningState, { ...planningOptions, rootDir, count: 5 });
  const founderBriefResult = planningOptions.ai
    ? await generateFounderBriefWithModel(planningState, { ...planningOptions, rootDir })
    : { brief: generateFounderCommandBrief(planningState), aiMode: 'mock' };
  const founderBrief = founderBriefResult.brief;
  const metrics = buildMetrics(planningState);
  const baselineNextBestMoneyAction = getNextBestMoneyAction(planningState);
  const learnedDecision = learning.summary?.nextExperiment || {};
  const learnedNextAction = learnedDecision.should_adapt
    ? `Run one ${learnedDecision.change_dimension || 'measurement'} experiment: ${learnedDecision.reason || 'adapt from the latest evidence.'}`
    : '';
  const nextBestMoneyAction = learnedNextAction || botOutput.nextBestMoneyAction || baselineNextBestMoneyAction;
  const executiveDecisionWrite = botId === 'executive-agent'
    ? await appendExecutiveDecision(rootDir, {
      decision: learnedNextAction || botOutput.executiveDecision?.decision || botOutput.summary || nextBestMoneyAction,
      why: learnedNextAction ? learningDirective : (botOutput.executiveDecision?.why || botOutput.summary || ''),
      nextAction: nextBestMoneyAction,
      whatNotToDo: botOutput.executiveDecision?.whatNotToDo || [],
      confidence: botOutput.executiveDecision?.confidence,
      bot: botId,
      model: botOutput.model || providerStatus.model,
      source: command
    })
    : null;
  const connectorPlan = await generateConnectorPlanWithModel({
    ...planningState,
    ideas: ideaResult.ideas || planningState.ideas
  }, { ...planningOptions, rootDir });
  // Failed live planning is diagnostic output, not authority to enqueue or execute
  // the synthetic fallback plans. Preserve the queue for explicit human review.
  const livePlanningRequested = options.mock !== true && (
    options.ai === true
    || String(options.mode || env.MONEY_PRINTER_AI_MODE || '').trim().toLowerCase() === 'openai'
  );
  const planningFallback = (livePlanningRequested && providerStatus.mode !== 'openai')
    || [botOutput, ideaResult, founderBriefResult, connectorPlan]
      .some(result => result?.modelFallback === true);
  const actualAiMode = planningFallback ? 'mock' : providerStatus.mode;
  const operationsWrite = planningFallback ? { added: [] } : await addMoneyPrinterOperations(rootDir, [
    ...(botOutput.connectorOperations || []),
    ...(connectorPlan.operations || [])
  ]);
  const executedOperations = options.execute && !budgetExhausted && !planningFallback
    ? await executeApprovedMoneyPrinterOperations(rootDir, { ...options, execute: true })
    : [];
  const codexPrompt = await generateAndSaveCodexPrompt(rootDir, {
    ...planningState,
    ideas: ideaResult.ideas || planningState.ideas
  }, {
    ...planningOptions,
    ...(planningFallback ? { ai: false, mock: true } : {}),
    bot: botId,
    learningDirective
  });

  const report = {
    generatedAt: new Date().toISOString(),
    mode: actualAiMode === 'openai' ? 'openai' : 'dry-run',
    aiMode: actualAiMode,
    configuredAiMode: providerStatus.mode,
    planningFallback,
    executionBlockedByPlanningFallback: planningFallback,
    model: botOutput.model || providerStatus.model,
    command,
    botId,
    mission: loaded.state.businessConfig.mission,
    metrics,
    nextBestMoneyAction,
    founderBrief,
    botOutput,
    executiveDecision: executiveDecisionWrite?.entry || null,
    executiveDecisionPath: executiveDecisionWrite?.path || '',
    ideas: ideaResult.ideas || [],
    connectorOperationsPlanned: operationsWrite.added,
    connectorOperationsExecuted: executedOperations,
    liveModelBlockedByBudget: budgetExhausted,
    executionBlockedByBudget: Boolean(options.execute && budgetExhausted),
    nextCodexPrompt: codexPrompt.prompt,
    codexPromptPath: codexPrompt.promptPath,
    learning: learning.summary,
    learningDirective,
    learningObservationDeferred: deferLearningObservation,
    learningLedgerPath: learning.ledgerPath,
    rawModelOutputPath: botOutput.rawOutputPath
      || connectorPlan.rawOutputPath
      || ideaResult.rawOutputPath
      || founderBriefResult.rawOutputPath
      || ''
  };

  const reportPath = await writeMoneyPrinterReport(rootDir, 'daemon-cycle', report);
  const log = await appendMoneyPrinterEvent(rootDir, {
    command,
    bot: botId,
    inputSummary: loaded.state.businessConfig.mission,
    outputSummary: botOutput.summary,
    nextAction: nextBestMoneyAction,
    aiMode: actualAiMode,
    configuredAiMode: providerStatus.mode,
    planningFallback,
    executionBlockedByPlanningFallback: planningFallback,
    model: botOutput.model || providerStatus.model,
    operationsPlanned: operationsWrite.added.length,
    operationsExecuted: executedOperations.length,
    executiveDecisionId: executiveDecisionWrite?.entry?.id || '',
    learningMilestone: learning.summary.milestone,
    learningStalledCycles: learning.summary.stalledCycles,
    learningChangeDimension: learning.summary.nextExperiment?.change_dimension || '',
    learningObservationDeferred: deferLearningObservation,
    liveModelBlockedByBudget: budgetExhausted,
    executionBlockedByBudget: Boolean(options.execute && budgetExhausted)
  });

  return {
    report,
    reportPath,
    event: log.event,
    eventLogPath: log.path,
    learning
  };
}
