"""plan editors

Revision ID: 0002
Revises: 0001
Create Date: 2026-11-29
"""

from alembic import op
import sqlalchemy as sa


revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "plan_editors",
        sa.Column("plan_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["plan_id"], ["plans.id"], name="fk_plan_editors_plans_plan_id", ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name="fk_plan_editors_users_user_id", ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("plan_id", "user_id", name="pk_plan_editors"),
    )
    op.create_index("ix_plan_editors_user_id", "plan_editors", ["user_id"])


def downgrade() -> None:
    op.drop_index("ix_plan_editors_user_id", table_name="plan_editors")
    op.drop_table("plan_editors")
