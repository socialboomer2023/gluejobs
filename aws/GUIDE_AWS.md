# The test casino on AWS, step by step

**Stage 1: one private test server.** No real money, no real prizes. Nobody can reach the server from the internet; you connect through
a private AWS connection. Do the steps in order. If something looks different from this guide, stop and send Claude the text you see.

**Never send anybody** your AWS password, an access key, the authenticator key or the ledger key. Claude does not need them.

| What | Costs, about |
|---|---|
| Server `t3.small`, running all month | $15 |
| Internet address | $4 |
| Disk and backups | $2 |

On the AWS Free plan this comes out of your credit. On any other plan it is charged to your card. When the server is switched off
(step 9), only about $2 a month remains.

## Which kind of account do you have?

AWS has two kinds. Open **IAM > Users > (any user) > Security credentials**. If there is no box **Console sign-in**, you have the **new AWS
experience**: there is no root user, you sign in with your own AWS Builder ID, and IAM users cannot get a password.

| | New AWS experience | Classic account (called "advanced" by AWS) |
|---|---|---|
| Step 1 | Turn on MFA for your AWS Builder ID: https://profile.aws.amazon.com/ > **Security** | Turn on MFA for root, see below |
| Step 3 | **Skip it.** Use your normal sign-in everywhere | Create your own user |

## Step 1. Secure the account (classic account)

1. Sign in at https://console.aws.amazon.com/ as **root** (the e-mail address you signed up with).
2. Click your account name (top right) > **Security credentials** > **Assign MFA device**, and follow the steps with your phone.

## Step 2. A cost alarm

1. Type **Budgets** in the search box at the top and open **Budgets** (Billing and Cost Management).
2. **Create budget** > **Use a template** > **Monthly cost budget**.
3. Amount: `25`. Enter your e-mail address. **Create budget**.

This sends a message. It does not stop the costs.

## Step 3. Your own user (classic account only)

1. Search for **IAM** and open it > **Users** > **Create user**.
2. User name: `windfall-owner`. Tick **Provide user access to the AWS Management Console**. If AWS asks, choose **I want to create an IAM user**.
3. Choose a password > **Next** > **Attach policies directly** > tick **AdministratorAccess** > **Next** > **Create user**.
4. Write down the **Console sign-in URL** that is shown.
5. Open the user > **Security credentials** > **Assign MFA device**.
6. Do **not** create an access key.
7. Sign out. Sign in again with the sign-in URL as `windfall-owner`.

## Step 4. Create the server

1. Top right: choose the region **US East (N. Virginia)**.
2. Save this file on your computer (right-click > **Save link as**):
   https://raw.githubusercontent.com/socialboomer2023/gluejobs/aws-implementation/aws/windfall-stage1.yaml
3. Search for **CloudFormation** and open it > **Create stack** (with new resources).
4. **Choose an existing template** > **Upload a template file** > choose `windfall-stage1.yaml` > **Next**.
5. Stack name: `windfall`. Change nothing else > **Next**.
6. At the bottom tick **I acknowledge that AWS CloudFormation might create IAM resources** > **Next** > **Submit**.

**Expected:** `CREATE_IN_PROGRESS`, and after about 5 to 15 minutes `CREATE_COMPLETE`. Press the refresh button.

**If it says `ROLLBACK_COMPLETE`:** open the tab **Events**, find the *first* line with `CREATE_FAILED` and send Claude its text.
Then **Delete** the stack before you try again.

## Step 5. Start the casino

1. Search for **EC2** and open it > **Instances** > tick `windfall-casino` > **Connect** > tab **Session Manager** > **Connect**.
   A black window opens in the browser. If the button is grey, wait five minutes.
2. Type this and press Enter:

```bash
sudo casino setup
```

3. Choose a user name and a password (12 or more characters; nothing appears while you type).
4. Add the key that is shown to the authenticator app on your phone and type the 6 digits.

**Expected:** "The casino is running", "Saved in S3" and "Done". If you made a mistake, type the same command again.

A second admin is needed to approve things. Add one with:

```bash
sudo casino add-staff
```

This is a new, empty casino. Accounts from your laptop are not there.

## Step 6. Prepare your laptop (once)

1. Install the AWS command line tool: https://awscli.amazonaws.com/AWSCLIV2.msi
2. Install the Session Manager plugin: https://s3.amazonaws.com/session-manager-downloads/plugin/latest/windows/SessionManagerPluginSetup.exe
3. Open a **new** Command Prompt and get the AWS files in their own folder. Your present `gluejobs` folder stays as it is.

```bat
cd %USERPROFILE%\Documents
```

```bat
git clone --branch aws-implementation https://github.com/socialboomer2023/gluejobs.git gluejobs-aws
```

## Step 7. Play

1. Double-click `Documents\gluejobs-aws\aws\connect.bat`.
2. The first time, your browser opens: sign in the way you always do on the AWS website, then go back to the black window.
3. When it says **Waiting for connections**, open http://127.0.0.1:8001/ (players) or http://127.0.0.1:8001/backoffice (staff).

Leave the window open while you play. The connection closes when nothing happens for a while; start `connect.bat` again. The casino keeps
running. The casino on your laptop uses port 8000, this one uses 8001: look at the address to see which one you are in.

For another region than N. Virginia, type `setx AWS_CASINO_REGION us-east-2` (your region) once in a Command Prompt, then start `connect.bat`.
If the sign-in page lists several accounts, choose the one that holds the casino (in the new AWS experience: your **project**, not a root login).
If `login` is unknown, the AWS tool is too old: install it again from step 6 (2.32 or newer).

## Step 8. Everyday commands

In the black browser window of step 5:

| Command | What it does |
|---|---|
| `sudo casino status` | Is it running, which version |
| `sudo casino logs` | Last messages, useful for Claude |
| `sudo casino backup` | Backup now. It also happens every day |
| `sudo casino backups` | List of backups (kept 35 days) |
| `sudo casino restore NAME` | Puts a backup back. Afterwards do the check in the back office: **Overview > After the restore** |
| `sudo casino update` | Newest version from GitHub, with a backup first |

## Step 9. Save credit

Double-click `aws\stop_server.bat` when nobody is testing. Accounts and balances stay. `connect.bat` switches the server on again.

## Step 10. Remove everything

1. Type `sudo casino backup` on the server first. Deleting the stack **deletes all accounts and balances on the server**.
2. CloudFormation > `windfall` > **Delete**.
3. What stays on purpose: the backup bucket (S3) and the ledger key (Systems Manager > Parameter Store, `/windfall/...`). Delete them by hand
   if you are sure. Without the key the backups are useless.

**A new server from old backups:** create the stack again and enter the name of the old bucket in **ExistingBackupBucket**. On the server type
`sudo casino backups`, then `sudo casino restore NAME`, instead of `sudo casino setup`.

## Good to know

- **On the Free plan AWS closes the account** after 6 months or when the credit is used up. Download a backup from S3 and the key before that.
- If you make the GitHub repository private, new servers and `sudo casino update` stop working until the setup is changed. Tell Claude first.
- Do not use **Update stack** in CloudFormation without asking: some changes create a new, empty server.
- Payments, identity and location are still simulated, as on the laptop. Inviting testers over the internet is a later step (CloudFront).

## For developers

| File | Purpose |
|---|---|
| `windfall-stage1.yaml` | CloudFormation: network without inbound rules, server, backup bucket, server rights |
| `server/install.sh` | Installs Python, Java, the casino and the services (Ubuntu 24.04) |
| `server/casino` | The command of step 8 |
| `server/cloud_store.py` | Backups in S3, ledger key in the Parameter Store |
| `server/systemd/` | Service and daily backup timer. The casino process cannot reach the instance's AWS credentials |
| `connect.bat`, `stop_server.bat` | For the laptop |
| `tests/test_aws.py` | Checks without an AWS account |

Tested in a Linux container with Ubuntu 24.04 and a simulated S3 and Parameter Store: installation, setup, staff, backup, restore on the same and on
an empty server, update, all casino tests on Python 3.12, reports with 1.7 GB of memory. In real use since 24 December in the
owner's account (new AWS experience, Ohio): template, `setup`, port forwarding and `connect.bat` work. **Not tried there yet:** `restore`, `update`,
the reports, and the nightly timer.
