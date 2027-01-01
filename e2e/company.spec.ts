import { expect, test } from '@playwright/test'
import { closePages, enterName, fromMail, inOffice, newPage, screenshot, signInWithCode, toast } from './support.ts'

// An owner manages the company in the People panel: an invitation by email, and the end of a membership.

const run = Date.now().toString(36)
const olga = { email: `company-olga-${run}@example.com`, name: 'Olga' }
const max = { email: `company-max-${run}@example.com`, name: 'Max' }

test.afterAll(closePages)

test('an owner invites by email, cancels an invitation and removes a member', async ({ browser }, testInfo) => {
  // Two browsers that sign up and draw the office in software: more than the default 30 s on a CI runner.
  test.setTimeout(120_000)

  const owner = await newPage(browser)
  await owner.goto('/')
  await signInWithCode(owner, olga.email)
  await enterName(owner, olga.name)
  await owner.getByTestId('company-name').fill('Invite Co')
  await owner.getByTestId('office-name').fill('HQ')
  await owner.getByTestId('create-company').click()
  await inOffice(owner)
  const officeUrl = owner.url()

  await owner.getByTestId('people-toggle').click()
  const invite = async (email: string): Promise<void> => {
    await owner.getByTestId('invite-email').fill(email)
    await owner.getByTestId('invite-email-send').click()
    await expect(owner.getByTestId('invite-email-notice')).toHaveText(`Invitation sent to ${email}.`)
  }
  await invite(`wrong-${max.email}`)
  await invite(max.email)
  await expect(owner.getByTestId('pending-invitation')).toHaveCount(2)
  await owner.getByRole('button', { name: `Cancel the invitation for wrong-${max.email}` }).click()
  await expect(owner.getByTestId('pending-invitation')).toHaveCount(1)
  await screenshot(owner, 'company-invitations', testInfo)

  // Max follows the link in the mail, signs up with that address and accepts.
  const member = await newPage(browser)
  await member.goto(await fromMail(max.email, /Accept the invitation: (\S+)/))
  await signInWithCode(member, max.email)
  await enterName(member, max.name)
  await member.getByTestId('invitation-accept').click()
  await inOffice(member)
  // A member cannot invite or remove.
  await member.getByTestId('people-toggle').click()
  await expect(member.getByTestId('people-panel')).toBeVisible()
  await expect(member.getByTestId('invite-by-email')).toHaveCount(0)

  const maxRow = owner.getByTestId('person-row').filter({ hasText: max.name })
  await expect(maxRow).toHaveAttribute('data-online', 'true')
  await maxRow.click()
  await owner.getByTestId('profile-remove').click()
  await owner.getByTestId('profile-remove-confirm').click()
  await expect(toast(owner, `${max.name} is no longer in the company`)).toBeVisible()
  await expect(maxRow).toHaveCount(0)

  // Max is out at once and cannot come back.
  await expect(member.getByTestId('connection-closed')).toHaveAttribute('data-reason', 'removed')
  await member.goto(officeUrl)
  await expect(member.getByText('Office not found')).toBeVisible()
})
