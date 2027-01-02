import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { queryPortfolio, querySchedule } from "../lib/workload/queries";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, withWorkloadUserFixture } from "./helpers/workloadTestDb";

test("portfolio aliases, event dates, source links and CRM metadata use current visibility", async (t) => {
  for (const [key, value] of Object.entries({ WORKLOAD_ENABLED: "true", CRM_ENABLED: "true" })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const db = await createWorkloadTestDb();
  const projectId = randomUUID();
  const noDateId = randomUUID();
  const clientId = randomUUID();
  const linkedEventId = randomUUID();
  const opportunityId = randomUUID();
  const privateOpportunityId = randomUUID();
  const teamId = randomUUID();
  const teamName = "WL09 Team " + teamId.slice(0, 8);
  const privateName = "Budget-only opportunity " + randomUUID();
  const privateClient = "Private CRM client " + randomUUID();
  const privateMilestone = "Native source milestone " + randomUUID();
  const filters = { asOf: "2026-11-20", from: "2026-11-17", to: "2026-11-26", includeForecast: true, team: teamId } as const;
  try {
    await withWorkloadUserFixture(db, async (admin) => {
      await withWorkloadUserFixture(db, async (member) => {
        await db.$transaction(async (tx) => {
          await assertWorkloadDatabaseIdentity(tx);
          await tx.user.update({ where: { id: admin.id }, data: { role: "ADMIN" } });
          await tx.salesTeam.create({ data: { id: teamId, name: teamName } });
          await tx.client.create({ data: { id: clientId, responsibleTeamId: teamId, name: privateClient } });
          await tx.expectedEvent.create({ data: {
            id: linkedEventId, clientId, programTypeCode: "OTHER", precision: "DAY",
            year: 2026, month: 11, date: new Date("2026-11-19"), source: "MANUAL", note: "Hidden note",
          } });
          const opportunity = {
            clientId, responsibleTeamId: teamId, expectedYear: 2026, expectedMonth: 11, source: "MANUAL",
            demandSignal: "CONFIRMED", stage: "BIDDING", programTypeCode: "OTHER",
          };
          await tx.opportunity.createMany({ data: [
            { ...opportunity, id: opportunityId, name: "Linked opportunity", expectedEventId: linkedEventId },
            { ...opportunity, id: privateOpportunityId, name: privateName, budgetMin: 852456123, briefSummary: "Private bid brief" },
          ] });
          await tx.project.createMany({ data: [
            { id: projectId, name: "WL09 Carrier", sourceOpportunityId: opportunityId, executionStartAt: new Date("2026-11-24") },
            { id: noDateId, name: "WL09 Backlog" },
          ].map((project) => ({ ...project, ownerId: admin.id, responsibleTeamId: teamId, status: "ON_PROCESS", category: "INTERNAL" as const })) });
          await tx.projectMilestone.createMany({ data: [
            { projectId, title: "Ordinary project milestone", onDate: new Date("2026-11-18"), isEventDay: false },
            { projectId, title: privateMilestone, onDate: new Date("2026-11-19"), isEventDay: true },
            { projectId, title: "D-day", onDate: new Date("2026-11-20"), isEventDay: true },
            { projectId, title: "Later event", onDate: new Date("2026-11-23"), isEventDay: true },
          ] });
        });

        try {
          const invalid = await queryPortfolio(db, member, { ...filters, asOf: "" });
          assert.ok(!invalid.ok && invalid.code === "INVALID");
          const allowed = await querySchedule(db, admin, filters);
          assert.ok(allowed.ok);
          const project = allowed.data.rows.find(({ name }) => name === "WL09 Carrier");
          assert.equal(project?.eventDate, "2026-11-20");
          assert.equal(project?.milestones.length, 4);
          assert.equal(project?.sourceHref, "/projects/" + projectId + "?view=gantt");
          assert.equal(allowed.data.noDate.filter(({ sourceKind }) => sourceKind === "PROJECT").length, 1);
          assert.equal(allowed.data.noDate[0].eventDate, null);

          const later = await querySchedule(db, admin, { ...filters, asOf: "2026-11-25" });
          assert.ok(later.ok);
          assert.equal(later.data.rows.find(({ name }) => name === "WL09 Carrier")?.eventDate, "2026-11-23");

          const limited = await querySchedule(db, member, filters);
          assert.ok(limited.ok);
          const carrier = limited.data.rows.find(({ name }) => name === "WL09 Carrier");
          assert.equal(carrier?.eventDate, "2026-11-24");
          assert.equal(carrier?.key, project?.key);
          assert.equal(carrier?.sourceHref, null);
          assert.deepEqual(carrier?.milestones, []);
          assert.equal(limited.data.rows.length + limited.data.noDate.length, 3);
          const forecast = limited.data.noDate.find(({ sourceKind }) => sourceKind === "BIDDING");
          assert.equal(forecast?.name, "Chương trình CRM");
          assert.equal(forecast?.sourceHref, null);
          assert.ok(forecast?.reasons.some(({ kind }) => kind === "UNRECONCILED"));
          const raw = JSON.stringify(limited.data);
          for (const privateValue of [clientId, privateClient, projectId, noDateId, opportunityId, privateOpportunityId, linkedEventId,
            privateMilestone, privateName, "852456123", "Private bid brief", "Hidden note"]) {
            assert.equal(raw.includes(privateValue), false);
          }
          const hiddenSearch = await querySchedule(db, member, { ...filters, q: privateName.slice(0, 20) });
          assert.ok(hiddenSearch.ok && hiddenSearch.data.rows.length === 0 && hiddenSearch.data.noDate.length === 0);
          process.env.CRM_ENABLED = "false";
          const disabled = await querySchedule(db, admin, filters);
          assert.ok(disabled.ok && disabled.data.noDate.some(({ name, sourceHref }) => name === "Chương trình CRM" && sourceHref === null));

          await db.$transaction(async (tx) => {
            await assertWorkloadDatabaseIdentity(tx);
            await tx.user.update({ where: { id: member.id }, data: { isActive: false } });
          });
          const inactive = await querySchedule(db, member, filters);
          assert.ok(!inactive.ok && inactive.code === "FORBIDDEN");
        } finally {
          await db.$transaction(async (tx) => {
            await assertWorkloadDatabaseIdentity(tx);
            await tx.project.deleteMany({ where: { id: { in: [projectId, noDateId] }, ownerId: admin.id } });
            await tx.opportunity.deleteMany({ where: { id: { in: [opportunityId, privateOpportunityId] }, clientId } });
            await tx.expectedEvent.deleteMany({ where: { id: linkedEventId, clientId } });
            await tx.client.deleteMany({ where: { id: clientId, responsibleTeamId: teamId } });
            await tx.salesTeam.deleteMany({ where: { id: teamId, name: teamName } });
          });
        }
      });
    });
  } finally {
    await db.$disconnect();
  }
});
